// @vitest-environment node
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { requireRole } from "@/lib/auth/require-role";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { avancar } from "@/lib/assistente-gerencial/executar-plano";
import { assinarPlano } from "@/lib/assistente-gerencial/assinatura-do-plano";
import { createClient } from "@/lib/supabase/server";
import { audit } from "@/lib/audit";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { POST } from "./route";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock(import("@/lib/assistente-gerencial/executar-plano"), async (importar) => ({
  ...(await importar()),
  avancar: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID(),
  versao = "2026-12-01T00:00:00Z";
const url = "http://localhost/api/v1/assistente-gerencial/plano";
function plano() {
  return assinarPlano({
    org,
    usuario,
    id: randomUUID(),
    vence: new Date(Date.now() + 60000).toISOString(),
    publico: null,
    fuso: "UTC",
    conferidos: [],
    passos: [
      {
        tipo: "regra",
        id,
        versao,
        nome: "Entrada",
        ativa: true,
        entrada: "interesse",
        saida: "prioridade",
      },
    ],
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario },
    org: { orgId: org },
  } as never);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
});
function enviar(dados: unknown, token = false) {
  return POST(
    new Request(url, {
      method: "POST",
      body: JSON.stringify(dados),
      headers: token ? { authorization: "Bearer teste" } : {},
    }),
  );
}
it("nega execução sem confirmação explícita, com alvo trocado, suporte restrito, token ou módulo desligado", async () => {
  const p = plano(),
    entrada = { plano: p, acao: "confirmar" };
  expect((await enviar({ plano: p })).status).toBe(422);
  expect((await enviar(entrada, true)).status).toBe(404);
  vi.mocked(assistenteHabilitado).mockResolvedValueOnce(false);
  expect((await enviar(entrada)).status).toBe(404);
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(
    new Response(null, { status: 403 }) as never,
  );
  expect((await enviar(entrada)).status).toBe(403);
  p.dados.usuario = randomUUID();
  expect((await enviar(entrada)).status).toBe(409);
  expect(avancar).not.toHaveBeenCalled();
});
it("recusa JSON incompleto no corpo ou junto ao anexo antes de executar o plano", async () => {
  const form = new FormData();
  form.set("pedido", "{");
  form.set("arquivo", new File(["%PDF-1.4"], "teste.pdf", { type: "application/pdf" }));
  for (const body of ["{", form]) {
    const resposta = await POST(new Request(url, { method: "POST", body }));
    expect(resposta.status).toBe(422);
    expect(resposta.headers.get("X-Request-Id")).toBeTruthy();
  }
  expect(createClient).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});
it("a consulta não autoriza gravação", async () => {
  const p = plano();
  vi.mocked(avancar).mockResolvedValueOnce(p);
  expect((await enviar({ plano: p, acao: "conferir" })).status).toBe(200);
  expect(avancar).toHaveBeenCalledWith(
    expect.objectContaining({ org, usuario }),
    p.dados,
    false,
    url,
  );
});
it("a operação nativa compara empresa, versão e estado no UPDATE e não audita sucesso se a versão mudou", async () => {
  const method = () => vi.fn().mockReturnThis();
  const leitura = {
    select: method(),
    eq: method(),
    maybeSingle: async () => ({ data: { id, trigger_event: "lead.created" } }),
  };
  const escrita = {
    update: method(),
    eq: method(),
    select: method(),
    single: async () => ({ error: { code: "PGRST116" } }),
  };
  vi.mocked(createClient).mockResolvedValue({
    from: vi.fn().mockReturnValueOnce(leitura).mockReturnValueOnce(escrita),
  } as never);
  const r = await PATCH(
    new NextRequest("http://localhost/api/v1/automation-rules/" + id, {
      method: "PATCH",
      body: JSON.stringify({ is_active: true }),
    }),
    { params: Promise.resolve({ id }), revisao: { empresa: org, usuario, versao, ativa: false } },
  );
  expect(r.status).toBe(409);
  expect(escrita.eq.mock.calls).toEqual([
    ["id", id],
    ["organization_id", org],
    ["updated_at", versao],
    ["is_active", false],
  ]);
  expect(audit).not.toHaveBeenCalled();
});

it("uma conferência vencida alerta sobre possível gravação e não executa", async () => {
  const vencido = assinarPlano({ ...plano().dados, vence: new Date(0).toISOString() });
  const r = await enviar({ plano: vencido, acao: "conferir" });
  expect(r.status).toBe(409);
  expect((await r.json()).error.message).toMatch(/pode ter sido gravado.*Confira os registros/);
  expect(avancar).not.toHaveBeenCalled();
});
