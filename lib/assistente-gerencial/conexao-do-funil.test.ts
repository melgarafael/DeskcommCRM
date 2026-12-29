import { beforeEach, expect, it, vi } from "vitest";
import { conexaoDoFunil } from "./conexao-do-funil";

const m = vi.hoisted(() => ({
  query: vi.fn(),
  binding: vi.fn(),
  login: vi.fn(),
  assinatura: true,
}));
vi.mock("@/lib/ai/skills/db", () => ({ getSkillsPool: () => ({ query: m.query }) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/agent-engine/edge/llm/binding-do-ponto", () => ({ carregarBinding: m.binding }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({ lerLoginCodex: m.login }));
vi.mock("@/lib/ai/pontos/provedores-oferecidos", () => ({
  provedorOferecido: async () => (id: string) =>
    id === "openai-assinatura" ? m.assinatura : id === "openai",
}));
const chave = {
  id: "chave",
  provider: "openai",
  label: "Loja",
  validada: true,
  recusada: false,
  modelos: ["gpt-4o"],
};
function dados(rows: unknown[], llm: unknown = null) {
  m.query
    .mockResolvedValueOnce({ rows: [{ llm }] })
    .mockResolvedValueOnce({ rows })
    .mockResolvedValueOnce({
      rows: [{ provider: "openai", model_id: "gpt-4o", supports_tools: true }],
    });
}
beforeEach(() => {
  m.query.mockReset();
  m.binding.mockReset().mockResolvedValue(null);
  m.assinatura = true;
  m.login.mockReset();
});
it("sem credenciais não usa a chave da instalação nem abre o compositor", async () => {
  m.assinatura = false;
  dados([]);
  expect(await conexaoDoFunil("loja")).toMatchObject({
    estado: "configurar",
    opcoes: [],
    assinatura: false,
  });
  expect(m.binding).toHaveBeenCalledWith(expect.anything(), "loja", "gerencial_chat");
  expect(m.query.mock.calls[1]?.[0]).toContain("organization_id=$1 and is_active");
  expect(m.query.mock.calls[1]?.[1]).toEqual(["loja"]);
});
it("a escolha de Provedores prevalece sobre o padrão e exige a chave específica", async () => {
  m.binding.mockResolvedValue({ credential_id: "outra", provider: "openai", model_id: "gpt-4o" });
  dados([chave], { provider: "openai", default_model: "gpt-4o" });
  expect(await conexaoDoFunil("loja")).toMatchObject({
    estado: "configurar",
    opcoes: [{ id: "chave", modelo: "gpt-4o" }],
  });
  dados([{ ...chave, id: "outra" }]);
  expect(await conexaoDoFunil("loja")).toEqual({ estado: "pronta" });
});
it("não libera uma chave em validação ou recusada nem um modelo fora da lista autorizada", async () => {
  dados([{ ...chave, validada: false }, { ...chave, validada: false, recusada: true }, chave], {
    provider: "openai",
    default_model: "gpt-4o",
    enabled_models: ["outro"],
  });
  expect(await conexaoDoFunil("loja")).toMatchObject({
    estado: "configurar",
    pendente: true,
    recusada: true,
    opcoes: [],
    semModelo: true,
  });
});
it("usa o catálogo da própria assinatura e recusa um login antigo", async () => {
  const conta = { ...chave, provider: "openai-assinatura" };
  dados([conta]);
  m.login.mockResolvedValue(null);
  expect(await conexaoDoFunil("loja")).toMatchObject({
    estado: "configurar",
    opcoes: [],
    recusada: true,
  });
  m.query.mockReset();
  dados([conta]);
  m.login.mockResolvedValue({ access_token: "nao-expor" });
  const estado = await conexaoDoFunil("loja");
  expect(estado).toMatchObject({ estado: "configurar", opcoes: [{ modelo: "gpt-4o" }] });
  expect(JSON.stringify(estado)).not.toContain("nao-expor");
});
it("degrada para edição manual se a leitura falhar", async () => {
  m.binding.mockRejectedValue(new Error("indisponível"));
  expect(await conexaoDoFunil("loja")).toEqual({ estado: "indisponivel" });
});
