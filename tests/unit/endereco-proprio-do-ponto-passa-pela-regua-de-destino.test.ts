/**
 * O ENDEREÇO PRÓPRIO DE UM PONTO DE IA PASSA PELA RÉGUA DE DESTINO EM TODO PROVEDOR.
 *
 * `ai_purpose_bindings.base_url` é gravado por quem administra a ORGANIZAÇÃO,
 * e a regra de destino de organização (`fetchParaDestinoDaOrganizacao`) diz
 * que endereço na rede do servidor não vale. Este arquivo cobra a regra em todo
 * provedor que aceita endereço próprio e em todo caminho que usa o ponto
 * (turno do agente, pontos de IA do app, embedding), pelo ponto único
 * `fetchDoEnderecoDoProvedor`.
 *
 * Técnica: SDK real, `globalThis.fetch` dublado, DNS dublado. A asserção é se
 * a chamada SAIU. O controle positivo (endereço público e endereço da
 * INSTALAÇÃO) prova que a régua não está recusando tudo.
 */
import { generateText, type LanguageModel } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dns = vi.hoisted(() => ({ mapa: { litellm: "172.18.0.9" } as Record<string, string> }));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn(async (nome: string) => [{ address: dns.mapa[nome] ?? "93.184.216.34", family: 4 }]);
  return { lookup, default: { lookup } };
});

// Banco dublado para os dois caminhos que leem o binding: `gateway-binding`
// (pontos de IA do app) e o resolvedor da chave de embedding.
const banco = vi.hoisted(() => ({
  bindings: [] as Array<Record<string, unknown>>,
  credenciais: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linhas =
        tabela === "ai_purpose_bindings" ? banco.bindings : tabela === "ai_provider_credentials" ? banco.credenciais : [];
      const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
      const achadas = () => linhas.filter((l) => filtros.every((f) => f(l)));
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          filtros.push((l) => l[coluna] === valor);
          return q;
        },
        not: () => q,
        order: () => q,
        limit: () => q,
        then: (ok: (v: { data: unknown; error: unknown }) => void) => ok({ data: achadas(), error: null }),
        maybeSingle: async () => ({ data: achadas()[0] ?? null, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/crypto/aes_gcm", () => ({
  decryptKey: () => "chave-da-organizacao",
  byteaToBuffer: (v: unknown) => v,
}));

import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";

const ORG = "33333333-3333-4333-8333-333333333333";
const LOOPBACK = "http://127.0.0.1:4000/v1";
const PUBLICO = "https://gw.exemplo/v1";

let saidas: string[];
let fetchOriginal: typeof globalThis.fetch;

beforeEach(() => {
  saidas = [];
  banco.bindings = [];
  banco.credenciais = [];
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    saidas.push(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = fetchOriginal;
  vi.unstubAllEnvs();
});

/** Roda a chamada e devolve o erro (ou `null`); a resposta dublada não precisa ser válida. */
async function chamar(model: LanguageModel): Promise<string | null> {
  try {
    await generateText({ model, prompt: "oi", maxRetries: 0 });
    return null;
  } catch (erro) {
    return erro instanceof Error ? erro.message : String(erro);
  }
}

const MODELO: Record<string, string> = {
  openrouter: "qwen3.8-flash",
  deepseek: "deepseek-chat",
  requesty: "openai/gpt-4o-mini",
  custom: "qualquer-modelo",
};
const COM_ENDERECO_PROPRIO = Object.keys(MODELO);

describe("turno do agente (registry do agent-engine)", () => {
  const registry = createDefaultRegistry();

  it.each(COM_ENDERECO_PROPRIO)("%s: endereço da organização na rede do servidor não recebe a chamada", async (p) => {
    const erro = await chamar(registry[p]!("sk-x", MODELO[p]!, LOOPBACK));
    expect(erro).toMatch(/unsafe_url:/);
    expect(saidas, `${p} chamou ${LOOPBACK}`).toEqual([]);
  });

  it.each(COM_ENDERECO_PROPRIO)("%s: endereço público da organização segue (controle)", async (p) => {
    await chamar(registry[p]!("sk-x", MODELO[p]!, PUBLICO));
    expect(saidas.map((u) => new URL(u).host)).toEqual(["gw.exemplo"]);
  });

  it("o endereço da INSTALAÇÃO não passa pela régua da organização (controle)", async () => {
    vi.stubEnv("OPENROUTER_BASE_URL", "http://litellm:4000/v1");
    vi.resetModules();
    const { createDefaultRegistry: novo } = await import("@/lib/agent-engine/edge/llm/providers");
    await chamar(novo().openrouter!("sk-x", MODELO.openrouter!));
    expect(saidas.map((u) => new URL(u).host)).toEqual(["litellm:4000"]);
  });
});

describe("pontos de IA do app (gateway-binding)", () => {
  it.each(["openrouter", "deepseek", "requesty"])(
    "%s: endereço da organização na rede do servidor não recebe a chamada",
    async (p) => {
      banco.bindings = [
        { organization_id: ORG, purpose: "sentiment_classify", is_enabled: true, provider: p, credential_id: "cred-1", model_id: MODELO[p], base_url: LOOPBACK },
      ];
      banco.credenciais = [{ id: "cred-1", organization_id: ORG, is_active: true }];
      const { resolverModeloDoPonto } = await import("@/lib/ai/gateway-binding");
      const r = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");
      expect(r?.origem).toBe("binding");
      expect(await chamar(r!.model)).toMatch(/unsafe_url:/);
      expect(saidas, `${p} chamou ${LOOPBACK}`).toEqual([]);
    },
  );
});

describe("embedding (base de conhecimento)", () => {
  function bindingDeEmbedding(baseUrl: string | null) {
    banco.bindings = [
      { organization_id: ORG, purpose: "embedding_indexar", is_enabled: true, credential_id: "cred-1", model_id: "openai/text-embedding-3-small", base_url: baseUrl },
    ];
    banco.credenciais = [
      { id: "cred-1", organization_id: ORG, provider: "openrouter", label: "x", api_key_encrypted: "x", api_key_iv: "x", api_key_tag: "x", is_active: true },
    ];
  }

  it("endereço da organização na rede do servidor não recebe a chamada", async () => {
    bindingDeEmbedding(LOOPBACK);
    const { embedText } = await import("@/lib/ai/embed");
    await expect(embedText("oi", { organizationId: ORG, ponto: "embedding_indexar" })).rejects.toThrow(/unsafe_url:/);
    expect(saidas, `embedding chamou ${LOOPBACK}`).toEqual([]);
  });

  it("endereço público da organização segue (controle)", async () => {
    bindingDeEmbedding(PUBLICO);
    const { embedText } = await import("@/lib/ai/embed");
    await embedText("oi", { organizationId: ORG, ponto: "embedding_indexar" }).catch(() => null);
    expect(saidas.map((u) => new URL(u).host)).toEqual(["gw.exemplo"]);
  });
});
