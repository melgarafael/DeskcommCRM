/**
 * Ponto de modelo FIXO não pede chave própria: com a lista do dono preenchida, os pontos FIXOS
 * (transcrição, embedding) usam modelos que a lista nunca contém — o catálogo que o dono
 * marca só tem `supports_tools` —, e o PUT não pode recusá-los. Usa a regra REAL (modelosDoPlano).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ escritas: [] as string[] }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/instalacao/modulos", async (o) => ({ ...(await o<object>()), moduloLigado: async () => true }));
vi.mock("@/lib/instalacao/config", async (o) => ({
  ...(await o<object>()),
  valorDaInstalacao: async () => ({ fonte: "banco", valor: "anthropic/claude-haiku-5-5" }),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u", idioma: "pt" }, org: { orgId: "org", role: "admin" } }),
}));

let modeloDoCatalogo: Record<string, unknown> | null = null;
const banco = {
  from: (tabela: string) => {
    const linha = tabela === "ai_purpose_bindings" ? null
      : tabela === "ai_models" ? modeloDoCatalogo
      : tabela === "cobranca_assinaturas" ? { organization_id: "org" }
      : tabela === "organizations" ? { settings: { llm: { provider: "anthropic", default_model: "claude-haiku-5-5" } } }
      : null;
    const cadeia: Record<string, unknown> = { maybeSingle: async () => ({ data: linha, error: null }) };
    for (const m of ["select", "eq", "is", "not", "in", "order", "limit"]) cadeia[m] = () => cadeia;
    for (const m of ["insert", "update", "upsert", "delete"]) cadeia[m] = () => { h.escritas.push(`${m}:${tabela}`); return cadeia; };
    return cadeia;
  },
  rpc: async () => ({ data: null, error: null }),
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => banco }));

import { PUT } from "@/app/api/v1/ai/providers/route";

const put = (corpo: unknown) => PUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }));

beforeEach(() => { h.escritas = []; });

describe("lista do dono preenchida, empresa com plano e sem chave própria", () => {
  it("CONTROLE: modelo de conversa fora da lista é recusado (a regra real está ligada)", async () => {
    modeloDoCatalogo = { model_id: "claude-sonnet-5-5", supports_tools: true, supports_vision: true };
    const res = await put({ purpose: "followup_turn", provider: "anthropic", model_id: "claude-sonnet-5-5" });
    expect(res.status).toBe(422);
    expect((await res.json())?.error?.code).toBe("model_requires_own_key");
    expect(h.escritas).toEqual([]);
  });
  it("transcrição 'Automático' (openai/whisper-1) é gravada", async () => {
    modeloDoCatalogo = { model_id: "whisper-1", supports_tools: false, supports_vision: false };
    const res = await put({ purpose: "transcricao_de_audio", provider: "openai", model_id: "whisper-1" });
    const corpo = await res.json();
    expect(corpo?.error?.code).not.toBe("model_requires_own_key");
    expect(h.escritas).toContain("upsert:ai_purpose_bindings");
  });
  it("embedding 'Automático' (openai/text-embedding-3-small) é gravado", async () => {
    modeloDoCatalogo = { model_id: "text-embedding-3-small", supports_tools: false, supports_vision: false };
    const res = await put({ purpose: "embedding_indexar", provider: "openai", model_id: "text-embedding-3-small" });
    const corpo = await res.json();
    expect(corpo?.error?.code).not.toBe("model_requires_own_key");
    expect(h.escritas).toContain("upsert:ai_purpose_bindings");
  });
});
