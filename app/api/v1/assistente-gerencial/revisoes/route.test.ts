// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import {
  listarProgresso,
  retomarPlano,
  cancelarPlano,
} from "@/lib/assistente-gerencial/progresso-do-plano";
import { GET, POST } from "./route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/progresso-do-plano", () => ({
  listarProgresso: vi.fn(),
  retomarPlano: vi.fn(),
  cancelarPlano: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
const org = randomUUID(),
  usuario = randomUUID(),
  url = "http://localhost/api/v1/assistente-gerencial/revisoes";
const aba = { "X-Assistente-Empresa": org, "X-Assistente-Pessoa": usuario };
const enviar = (b: unknown) =>
  POST(
    new Request(url, {
      method: "POST",
      headers: { ...aba, "content-type": "application/json" },
      body: JSON.stringify(b),
    }),
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
});
it("a lista usa somente a empresa e a pessoa da sessão", async () => {
  vi.mocked(listarProgresso).mockResolvedValue([]);
  expect((await GET(new Request(url, { headers: aba }))).status).toBe(200);
  expect(listarProgresso).toHaveBeenCalledWith(expect.objectContaining({ org, usuario }));
});
it("não aceita token ou módulo desligado nem consulta os planos", async () => {
  expect((await GET(new Request(url, { headers: { authorization: "Bearer teste" } }))).status).toBe(
    404,
  );
  vi.mocked(assistenteHabilitado).mockResolvedValue(false);
  expect((await GET(new Request(url))).status).toBe(404);
  expect(listarProgresso).not.toHaveBeenCalled();
});
it("nem o corpo escolhe a empresa nem o suporte de leitura pode renovar ou cancelar", async () => {
  expect((await enviar({ id: randomUUID(), acao: "retomar", org: randomUUID() })).status).toBe(422);
  vi.mocked(requireSupportWrite).mockResolvedValue(new Response(null, { status: 403 }) as never);
  expect((await enviar({ id: randomUUID(), acao: "encerrar" })).status).toBe(403);
  expect(retomarPlano).not.toHaveBeenCalled();
  expect(cancelarPlano).not.toHaveBeenCalled();
});
it("recusa a aba de outra empresa ou pessoa antes de ler o progresso", async () => {
  for (const headers of [
    { ...aba, "X-Assistente-Empresa": randomUUID() },
    { ...aba, "X-Assistente-Pessoa": randomUUID() },
  ]) {
    expect((await GET(new Request(url, { headers }))).status).toBe(409);
    expect(
      (
        await POST(
          new Request(url, {
            method: "POST",
            headers,
            body: JSON.stringify({ acao: "encerrar", id: randomUUID() }),
          }),
        )
      ).status,
    ).toBe(409);
  }
  expect(listarProgresso).not.toHaveBeenCalled();
  expect(cancelarPlano).not.toHaveBeenCalled();
});

it("um identificador inválido ou uma ação de execução não alcançam a operação", async () => {
  expect((await enviar({ id: "inválido", acao: "retomar" })).status).toBe(422);
  expect((await enviar({ id: randomUUID(), acao: "confirmar" })).status).toBe(422);
  expect(retomarPlano).not.toHaveBeenCalled();
  expect(cancelarPlano).not.toHaveBeenCalled();
});

it("encerrar usa a identidade da sessão sem recuperar o conteúdo", async () => {
  const id = randomUUID();
  expect((await enviar({ id, acao: "encerrar" })).status).toBe(200);
  expect(cancelarPlano).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ org, usuario }),
    id,
  );
  expect(retomarPlano).not.toHaveBeenCalled();
});
