// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { requestTurnDeps } from "./request-deps";

vi.mock("../env", () => ({
  loadEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    SUPABASE_SERVICE_ROLE_KEY: "apenas-para-teste",
    ANTHROPIC_API_KEY: "exemplo-anthropic",
    OPENAI_API_KEY: "exemplo-openai",
    OPENROUTER_API_KEY: "exemplo-openrouter",
    LLM_CACHE_TTL: "5m",
  }),
}));

afterEach(() => vi.unstubAllEnvs());

it("a prévia revisada mantém a configuração do motor e usa só a credencial da empresa", () => {
  vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "true");
  const deps = requestTurnDeps({ apenasCredencialDaEmpresa: true });
  expect(deps.registry).toBeUndefined();
  expect(deps.llmCfg).toMatchObject({ somenteCredencialDaEmpresa: true, cacheTtl: "5m" });
  for (const chave of ["anthropicApiKey", "openaiApiKey", "openrouterApiKey"]) {
    expect(deps.llmCfg).not.toHaveProperty(chave);
  }
});

it("a prévia do editor conserva as credenciais habituais da instalação", () => {
  vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "false");
  const deps = requestTurnDeps();
  expect(deps.llmCfg).toMatchObject({ openaiApiKey: "exemplo-openai", cacheTtl: "5m" });
  expect(deps.llmCfg).not.toHaveProperty("somenteCredencialDaEmpresa");
});
