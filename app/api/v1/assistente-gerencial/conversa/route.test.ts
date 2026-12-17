// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";
import { rastrearAtendimento } from "@/lib/assistente-gerencial/atendimento";
import { requireRole } from "@/lib/auth/require-role";
import { responderComIaDaEmpresa } from "@/lib/assistente-gerencial/modelo";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({
  assistenteHabilitado: async () => true,
}));
vi.mock("@/lib/assistente-gerencial/limite", () => ({
  limiteDeMensagens: async () => ({ allowed: true }),
}));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/atendimento", () => ({ rastrearAtendimento: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
const org = "22222222-2222-4222-8222-222222222222";
const usuario = "33333333-3333-4333-8333-333333333333";
const id = "44444444-4444-4444-8444-444444444444";
const auth = { ok: true, org: { orgId: org, role: "manager" }, user: { id: usuario } };
const corpo = {
  organizacao_da_aba: org,
  usuario_da_aba: usuario,
  caminho: "/app/inbox",
  conversa_id: id,
  mensagens: [{ role: "user", content: "Por que não chegou?" }],
};
function pedir(campos = {}) {
  return POST(
    new Request("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify({ ...corpo, ...campos }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue(auth as never);
  vi.mocked(responderComIaDaEmpresa).mockImplementation(async (parametros) => {
    const executar = parametros.tools?.rastrear_atendimento?.execute;
    if (!executar) throw new Error("Ferramenta de atendimento ausente");
    await executar({}, { toolCallId: "teste", messages: [], context: {} });
    return { result: { text: "Resposta de teste" } } as never;
  });
});
it("só atribui fonte à leitura bem-sucedida da Inbox", async () => {
  vi.mocked(rastrearAtendimento)
    .mockResolvedValueOnce({ estado: "conversa_indisponivel" } as never)
    .mockResolvedValueOnce({ estado: "saida_localizada", canal: "chat" } as never);
  expect((await (await pedir()).json()).data.fontes).toEqual([]);
  expect((await (await pedir()).json()).data.fontes).toEqual(["atendimento_na_inbox"]);
  expect(rastrearAtendimento).toHaveBeenLastCalledWith({}, org, id, true);
});
it("outra tela e autorização de outra empresa não permitem ler a conversa", async () => {
  expect((await (await pedir({ caminho: "/app/agenda" })).json()).data.fontes).toEqual([]);
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ...auth, org: { orgId: id } } as never);
  expect((await (await pedir()).json()).data.fontes).toEqual([]);
  expect(rastrearAtendimento).not.toHaveBeenCalled();
});
it("sem permissão para execuções só libera a parte autorizada", async () => {
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) } as never);
  vi.mocked(rastrearAtendimento).mockResolvedValueOnce({
    estado: "execucao_com_acesso_restrito",
    canal: "chat",
  } as never);
  await pedir();
  expect(rastrearAtendimento).toHaveBeenCalledWith({}, org, id, false);
});
