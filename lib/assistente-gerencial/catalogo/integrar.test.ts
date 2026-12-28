// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/v1/assistente-gerencial/plano/route";
import { requireRole } from "@/lib/auth/require-role";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { query, queryOne } from "@/lib/db";
import { audit } from "@/lib/audit";
import { iniciarJornada, vincularJornada } from "../coordenar-jornada";
import { integrarRevisao } from "./integrar";
import { avancar, revisarPendentes } from "./executar-plano";
import type { Plano } from "../plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/navigation/interface", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  destinosDaInterface: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  modulosLigados: async () => [],
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  capacidadesDaOrganizacao: async () => [],
}));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));
vi.mock("./executar-plano", () => ({ avancar: vi.fn(), revisarPendentes: vi.fn() }));

const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID(),
  recibo = { id, versao: new Date().toISOString() };
const preparar = () =>
  integrarRevisao({
    dados: {
      org,
      usuario,
      id: randomUUID(),
      publico: null,
      fuso: "UTC",
      vence: new Date(Date.now() + 600000).toISOString(),
      conferidos: [],
      passos: [
        { tipo: "ficha", id, nome: "Ana", telefone: null, email: "ana@example.test", versao: null },
      ],
    },
  });
function enviar(plano: Plano, acao = "confirmar") {
  return POST(
    new Request("http://localhost/api/v1/assistente-gerencial/plano", {
      method: "POST",
      body: JSON.stringify({ plano, acao }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "manager" },
    user: { id: usuario },
  } as never);
  vi.mocked(destinosDaInterface).mockReturnValue([{ href: "/app/contacts" }] as never);
  vi.mocked(revisarPendentes).mockImplementation(async (_c, d) => d.passos);
  vi.mocked(avancar).mockImplementation(async (_c, d) => ({
    dados: { ...d, conferidos: [recibo] },
  }));
});
it("recusa uma revisão adulterada ou cuja tela perdeu acesso antes de reservar o passo", async () => {
  const p = preparar();
  const falso = structuredClone(p);
  falso.dados.usuario = randomUUID();
  expect((await enviar(falso)).status).toBe(409);
  const trocado = structuredClone(p);
  trocado.dados.catalogo!.objetivo = "Outro objetivo";
  expect((await enviar(trocado)).status).toBe(409);
  vi.mocked(destinosDaInterface).mockReturnValue([]);
  expect((await enviar(p)).status).toBe(409);
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});
it("protege inclusive um passo, recupera a resposta perdida e recusa nova confirmação", async () => {
  const p = preparar();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce({ plan_id: p.dados.id })
    .mockResolvedValueOnce({ state: "done" });
  const resposta = await enviar(p);
  expect(resposta.status).toBe(200);
  const salvo = (await resposta.json()).data;
  expect(salvo.dados.conferidos).toEqual([recibo]);
  expect(salvo.assinatura).not.toBe(p.assinatura);
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "assistant.plan_step_verified",
      organizationId: org,
      actorUserId: usuario,
    }),
  );
  vi.mocked(queryOne).mockResolvedValue({ plan: salvo, state: "done" });
  expect((await (await enviar(p, "conferir")).json()).data).toEqual(salvo);
  expect((await enviar(p)).status).toBe(409);
  expect(avancar).toHaveBeenCalledTimes(1);
});
it("reconfere a permissão quando uma segunda aba tenta recuperar o recibo", async () => {
  const p = preparar();
  vi.mocked(queryOne).mockResolvedValue({ plan: p, state: "checking" });
  vi.mocked(destinosDaInterface).mockReturnValue([]);
  expect((await enviar(p, "conferir")).status).toBe(409);
  expect(avancar).not.toHaveBeenCalled();
});

it("preserva a sequência assinada na saída da operação do catálogo", async () => {
  const p = vincularJornada(
    preparar(),
    "catalogo",
    iniciarJornada({
      objetivo: "Cadastrar e vender",
      partes: [
        { via: "catalogo", resultado: "Cadastrar a Ana" },
        { via: "operacao", resultado: "Abrir o negócio" },
      ],
    }),
  );
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce({ plan_id: p.dados.id })
    .mockResolvedValueOnce({ state: "done" });
  const r = await enviar(p);
  expect(r.status).toBe(200);
  const { data } = await r.json();
  expect(data.dados.jornada).toEqual(p.dados.jornada);
  expect(data.dados.conferidos).toEqual([recibo]);
});
