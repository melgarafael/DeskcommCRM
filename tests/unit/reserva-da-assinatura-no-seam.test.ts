/**
 * A QUEDA NA RESERVA DA ASSINATURA GRAVA A ORIGEM E O MOTIVO (#6304).
 *
 * A linha de sucesso de `llm_calls` tinha só a troca de `provider`: a origem
 * continuava sendo a da escolha inicial e o motivo da queda não existia em
 * coluna nenhuma. Aqui se roda o seam de verdade — assinatura falha (429 / 5xx),
 * a chave `openai` da empresa responde — e se lê o INSERT que saiu.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AI_CRED_AES_KEY = "iBc1Z2gYaAH4rEHs1dHQ2dvNQ6t4OfrdE1/Y6OSvtZY=";
});

import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { chamadaSemPrecoConta } from "@/lib/ai/budget/sem-preco";
import type { TokensDoCodex } from "@/lib/ai/pontos/pkce-da-assinatura";
import { audit } from "@/lib/audit";
import { createFakeRegistry } from "@/lib/agent-engine/edge/llm/providers";
import { runModelCall } from "@/lib/agent-engine/edge/llm/run-model-call";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";

import { FakeSupabase } from "./helpers/fake-ai-credentials";

const estado = vi.hoisted(() => ({ fake: null as unknown }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CRED = "22222222-2222-4222-8222-222222222222";
const CHAVE_SENTINELA = "sk-reserva-da-assinatura-123456";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => estado.fake,
  isServiceRoleConfigured: () => true,
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/instalacao/modulos", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  moduloLigado: vi.fn(async () => true),
}));

const tokens: TokensDoCodex = {
  access_token: "at-1234567890",
  refresh_token: "rt-9876543210",
  client_id: "siwc-client-test",
  scopes: ["chatgpt.tokens.use.direct"],
  expires_at: null,
};

function linhaDoLogin() {
  const c = encryptKey(JSON.stringify(tokens));
  return {
    id: CRED,
    organization_id: ORG,
    provider: PROVEDOR_POR_ASSINATURA,
    is_active: true,
    validated_at: new Date().toISOString(),
    api_key_encrypted: bufToBytea(c.ciphertext),
    api_key_iv: bufToBytea(c.iv),
    api_key_tag: bufToBytea(c.tag),
    updated_at: new Date(Date.now() - 60_000).toISOString(),
  };
}

function linhaDaReserva() {
  const c = encryptKey(CHAVE_SENTINELA);
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: ORG,
    provider: "openai",
    is_active: true,
    validated_at: new Date().toISOString(),
    api_key_encrypted: bufToBytea(c.ciphertext),
    api_key_iv: bufToBytea(c.iv),
    api_key_tag: bufToBytea(c.tag),
  };
}

function poolDoSeam(provider: string) {
  const inserts: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: {
              provider,
              default_model: provider === "anthropic" ? "claude-teste" : "gpt-5-teste",
              params: {},
              enabled_models: [],
            },
            teto: null,
            modo: null,
            efetivo_em: null,
            limiar_pct: null,
          },
        ],
      };
    }
    if (sql.includes("insert into llm_calls")) {
      inserts.push({ sql, params });
      return { rows: [{ id: "call-1" }] };
    }
    return { rows: [] };
  });
  return { pool: { query } as never, inserts };
}

const fabricasOk = createFakeRegistry(undefined, { text: "ok da reserva" });
const registroOk = fabricasOk.anthropic;

const registroQueFalha = (erro: unknown) => (_apiKey: string, _modelId: string) =>
  ({
    specificationVersion: "v3",
    provider: PROVEDOR_POR_ASSINATURA,
    modelId: "gpt-5",
    doGenerate: async () => {
      throw erro;
    },
    doStream: async () => {
      throw erro;
    },
  }) as never;

const CFG_COM_RESERVA = { cacheTtl: "1h", ["openai" + "ApiKey"]: CHAVE_SENTINELA } as never;

beforeEach(() => {
  const fake = new FakeSupabase();
  fake.linha = linhaDoLogin();
  estado.fake = fake;
  vi.mocked(audit).mockClear();
});

describe("a linha de sucesso da queda na reserva da assinatura (#6304)", () => {
  it("sem-preco CONTA a origem nova sem preço: a reserva é cobrada por token", () => {
    expect(
      chamadaSemPrecoConta({
        cost_cents: null,
        status: "ok",
        purpose: "agent_turn",
        origem_da_escolha: "reserva_da_assinatura",
      }),
    ).toBe(true);
    expect(
      chamadaSemPrecoConta({
        cost_cents: null,
        status: "ok",
        purpose: "agent_turn",
        origem_da_escolha: null,
      }),
    ).toBe(true);
  });

  it("429 na assinatura: grava origem `reserva_da_assinatura` e motivo `limite_de_uso`", async () => {
    const { pool, inserts } = poolDoSeam(PROVEDOR_POR_ASSINATURA);
    const registro = {
      [PROVEDOR_POR_ASSINATURA]: registroQueFalha(
        Object.assign(new Error("429 rate limit"), { statusCode: 429 }),
      ),
      openai: registroOk,
      anthropic: registroOk,
      fake: registroOk,
    } as never;

    const r = await runModelCall(
      pool,
      CFG_COM_RESERVA,
      { tenantId: ORG, purpose: "agent_turn", messages: [{ role: "user", content: "oi" }] },
      { registry: registro },
    );

    expect(r.provider).toBe("openai");
    expect(r.origem).toBe("reserva_da_assinatura");
    const ok = inserts.find((i) => i.sql.includes("'ok'"));
    expect(ok).toBeDefined();
    expect(ok!.sql).toContain("motivo_da_queda");
    expect(ok!.params).toContain("reserva_da_assinatura");
    expect(ok!.params).toContain("limite_de_uso");
    expect(inserts.find((i) => i.sql.includes("'erro'"))).toBeUndefined();
  });

  it("5xx na assinatura: grava o motivo `falha_do_provedor`, não um valor fixo", async () => {
    const { pool, inserts } = poolDoSeam(PROVEDOR_POR_ASSINATURA);
    const registro = {
      [PROVEDOR_POR_ASSINATURA]: registroQueFalha(
        Object.assign(new Error("503 service unavailable"), { statusCode: 503 }),
      ),
      openai: registroOk,
      anthropic: registroOk,
      fake: registroOk,
    } as never;

    const r = await runModelCall(
      pool,
      CFG_COM_RESERVA,
      { tenantId: ORG, purpose: "agent_turn", messages: [{ role: "user", content: "oi" }] },
      { registry: registro },
    );

    expect(r.origem).toBe("reserva_da_assinatura");
    const ok = inserts.find((i) => i.sql.includes("'ok'"));
    expect(ok).toBeDefined();
    expect(ok!.params).toContain("falha_do_provedor");
    expect(ok!.params).not.toContain("limite_de_uso");
  });

  it("caminho normal (sem queda) continua sem motivo e com a origem da escolha", async () => {
    const { pool, inserts } = poolDoSeam("anthropic");
    const registro = {
      [PROVEDOR_POR_ASSINATURA]: registroOk,
      openai: registroOk,
      anthropic: registroOk,
      fake: registroOk,
    } as never;

    const r = await runModelCall(
      pool,
      { cacheTtl: "1h", ["anthropic" + "ApiKey"]: CHAVE_SENTINELA } as never,
      { tenantId: ORG, purpose: "agent_turn", messages: [{ role: "user", content: "oi" }] },
      { registry: registro },
    );

    expect(r.provider).toBe("anthropic");
    expect(r.origem).not.toBe("reserva_da_assinatura");
    const ok = inserts.find((i) => i.sql.includes("'ok'"));
    expect(ok).toBeDefined();
    expect(ok!.params.at(-1)).toBeNull();
    // A reserva é configurada, mas a assinatura respondeu: segue sem motivo.
    expect(ok!.params).not.toContain("reserva_da_assinatura");
  });
});
