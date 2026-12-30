/**
 * Toda porta que troca o modelo do atendente pergunta se o plano o paga (
 * `lib/ai/modelos-do-plano/regra.ts`; a regra em si é provada no teste dela). Aqui se prova que
 * a recusa chega ANTES do efeito: nada publicado, nenhum teste rodado, nada gravado.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";

const h = vi.hoisted(() => ({ fora: vi.fn(), doPlano: vi.fn(), liberados: vi.fn(), rodar: vi.fn(), gravar: vi.fn(), apagar: vi.fn(), escritas: [] as string[], atual: null as Record<string, unknown> | null, chave: null as Record<string, unknown> | null }));
vi.mock("@/lib/ai/modelos-do-plano/regra", () => ({ versaoForaDoPlano: h.fora, modelosDoPlano: h.doPlano, modelosLiberados: h.liberados }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/runtime/agent", () => ({ chaveDePlataforma: () => true }));
vi.mock("@/lib/agent-engine/agent/sandbox", () => ({ testAgentVersion: h.rodar }));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/instalacao/modulos", async (o) => ({ ...(await o<object>()), moduloLigado: async () => true }));
vi.mock("@/lib/instalacao/config", async (o) => ({ ...(await o<object>()), gravarPelaTela: h.gravar, voltarAoAmbiente: h.apagar }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (o) => ({ ...(await o<object>()), requirePlatformAdminEscrita: async () => ({ user: { id: "dono" } }) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: "u", idioma: "es" }, org: { orgId: "org", role: "admin" } }),
}));

const banco = {
  from: (tabela: string) => {
    const linha = tabela === "ai_purpose_bindings" ? h.atual
      : tabela === "ai_models" ? { model_id: "claude-sonnet-5-5", supports_tools: true, supports_vision: true }
      : tabela === "ai_agent_versions" ? { id: "v", provider: "anthropic", model: "claude-sonnet-5-5", credential_id: null, channel_session_id: null }
      : null;
    // A chave da empresa responde por FILTRO, como o PostgREST: desativada ou nunca conferida
    // só aparece para quem não perguntou por isso.
    const filtros: Array<(l: Record<string, unknown>) => boolean> = [];
    const cadeia: Record<string, unknown> = {
      maybeSingle: async () => ({
        data: tabela === "ai_provider_credentials" ? (h.chave && filtros.every((f) => f(h.chave!)) ? h.chave : null) : linha,
        error: null,
      }),
      single: async () => ({ data: { id: "run" }, error: null }),
    };
    for (const m of ["select", "is", "in", "order", "limit"]) cadeia[m] = () => cadeia;
    cadeia.eq = (coluna: string, valor: unknown) => { filtros.push((l) => !(coluna in l) || l[coluna] === valor); return cadeia; };
    cadeia.not = (coluna: string) => { filtros.push((l) => l[coluna] !== null && l[coluna] !== undefined); return cadeia; };
    for (const m of ["insert", "update", "upsert", "delete"]) cadeia[m] = () => { h.escritas.push(`${m}:${tabela}`); return cadeia; };
    return cadeia;
  },
  rpc: async (nome: string) => { h.escritas.push(`rpc:${nome}`); return { data: null, error: null }; },
};
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => banco }));

import { PATCH as salvarModelos } from "@/app/api/v1/admin/cobranca/modelos/route";
import { PATCH as trocarPadrao, PUT as trocarPonto } from "@/app/api/v1/ai/providers/route";
import { publishAgentVersion } from "@/lib/ai/agents/publish";
import { testarVersaoDoAgente } from "@/lib/ai/agents/teste-da-versao";

const pedido = (corpo: unknown, method: string) => new NextRequest("http://localhost/x", { method, body: JSON.stringify(corpo), headers: { "content-type": "application/json" } });
const CHAVE = "55555555-5555-4555-8555-555555555555";
const PONTO = { purpose: "followup_turn", provider: "anthropic", model_id: "claude-sonnet-5-5" };

beforeEach(() => {
  vi.clearAllMocks();
  h.escritas = [];
  h.atual = null;
  h.chave = null;
  h.fora.mockResolvedValue(true);
  h.doPlano.mockResolvedValue(new Set(["openai/gpt-5.6-luna"]));
  h.liberados.mockResolvedValue([]);
  h.gravar.mockResolvedValue({ ok: true });
  h.apagar.mockResolvedValue({ ok: true });
});

describe("o modelo que o plano não paga", () => {
  it("⭐ não publica", async () => {
    expect(await publishAgentVersion(banco as never, { orgId: "org", agentId: "a", versionId: "v" })).toMatchObject({ ok: false, code: MODELO_FORA_DO_PLANO });
    expect(h.escritas).toEqual([]);
  });

  it("⭐ não roda no botão Testar, que gasta a mesma chave", async () => {
    const r = await testarVersaoDoAgente(banco as never, { orgId: "org", agentId: "a", versionId: "v", pedido: { sample_message: "hola" } as never, ator: { userId: "u", apiTokenId: null, requestId: "r" } });
    expect(r).toMatchObject({ ok: false, codigo: MODELO_FORA_DO_PLANO, status: 422 });
    expect(h.rodar).not.toHaveBeenCalled();
    expect(h.escritas).toEqual([]);
  });

  it("⭐ não entra numa tarefa interna, e a pessoa lê o motivo no idioma dela", async () => {
    const res = await trocarPonto(pedido(PONTO, "PUT"));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatchObject({ code: MODELO_FORA_DO_PLANO, message: expect.stringContaining("no está incluido en tu plan") });
    expect(h.escritas).toEqual([]);
  });

  it("⭐ a tarefa que já usava o modelo pode ser regravada (ligar e desligar)", async () => {
    h.atual = { provider: "anthropic", model_id: "claude-sonnet-5-5" };
    await trocarPonto(pedido({ ...PONTO, is_enabled: false }, "PUT"));
    expect(h.escritas).toEqual(["upsert:ai_purpose_bindings"]);
  });

  it("⭐ não vira o padrão da empresa, que valeria em todas as tarefas", async () => {
    const res = await trocarPadrao(pedido({ provider: "anthropic", default_model: "claude-sonnet-5-5" }, "PATCH"));
    expect(res.status).toBe(422);
    expect(h.escritas).toEqual([]);
  });

  it.each([
    ["desativada", { is_active: false, validated_at: "2026-12-01" }],
    ["nunca conferida", { is_active: true, validated_at: null }],
  ])("⭐ a chave da empresa %s não serve de passe: 422, nada gravado", async (_nome, estado) => {
    h.chave = { id: CHAVE, provider: "anthropic", ...estado };
    const res = await trocarPonto(pedido({ ...PONTO, credential_id: CHAVE }, "PUT"));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("credencial_invalida");
    expect(h.escritas).toEqual([]);
  });

  it("a chave ativa e conferida da empresa segue valendo", async () => {
    h.chave = { id: CHAVE, provider: "anthropic", is_active: true, validated_at: "2026-12-01" };
    await trocarPonto(pedido({ ...PONTO, credential_id: CHAVE }, "PUT"));
    expect(h.escritas).toEqual(["upsert:ai_purpose_bindings"]);
  });

  it("sem limite, a troca segue", async () => {
    h.doPlano.mockResolvedValue(null);
    await trocarPonto(pedido(PONTO, "PUT"));
    expect(h.escritas).toEqual(["upsert:ai_purpose_bindings"]);
  });
});

describe("a lista de modelos do dono da instalação", () => {
  it("grava em ordem e sem repetir; vazia, apaga a chave", async () => {
    await salvarModelos(pedido({ modelos: ["openai/gpt-5.6-luna", "anthropic/claude-haiku-5-5", "openai/gpt-5.6-luna"] }, "PATCH"));
    expect(h.gravar).toHaveBeenCalledWith("COBRANCA_MODELOS_DE_IA", "anthropic/claude-haiku-5-5,openai/gpt-5.6-luna", { ehSegredo: false, ator: "dono" });
    expect((await salvarModelos(pedido({ modelos: [] }, "PATCH"))).status).toBe(200);
    expect(h.apagar).toHaveBeenCalledWith("COBRANCA_MODELOS_DE_IA");
  });
  it.each(["sem-provedor", "a/b,c/d", ""])("%j não é um modelo: 422, nada gravado", async (m) => {
    expect((await salvarModelos(pedido({ modelos: [m] }, "PATCH"))).status).toBe(422);
    expect(h.gravar).not.toHaveBeenCalled();
  });
});
