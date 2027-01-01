import { beforeEach, describe, expect, it, vi } from "vitest";

import { criarTetoDeNotasDoAgente, motivoDaNota } from "@/lib/agent-engine/agent/voz-do-turno";
import { registrarCustoDeVoz } from "@/lib/agent-engine/edge/crm/send-voice";
import { loadPublishedAgentConfigById } from "@/lib/agent-engine/agent/agent-config";
import { versionCreateSchema, versionPatchSchema } from "@/lib/ai/agents/validation";
import { MOTIVOS_DA_VOZ } from "@/lib/ai/voz/motivo";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "22222222-2222-4222-8222-222222222222";

function poolQueConta(total: number) {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows: [{ total }] }));
  return { pool: { query } as never, query };
}

function teto(pool: never, maximo: number | null) {
  return criarTetoDeNotasDoAgente({ pool, tenantId: ORG, conversationId: CONVERSA, maximo });
}

describe("motivoDaNota", () => {
  it.each([
    ["sempre", null, "sempre"],
    ["sempre", "audio", "sempre"],
    ["espelhar", "audio", "espelho"],
    ["quando_pede", "audio", "espelho"],
    ["quando_pede", "text", "pedido_do_cliente"],
    ["agente_decide", "audio", "espelho"],
    ["agente_decide", "text", "escolha_do_agente"],
    ["agente_decide", null, "escolha_do_agente"],
  ] as const)("%s com inbound %s grava %s", (vozQuando, inboundType, motivo) => {
    expect(motivoDaNota(vozQuando, inboundType)).toBe(motivo);
  });

  it("a lista é fechada", () => {
    expect([...MOTIVOS_DA_VOZ].sort()).toEqual([
      "escolha_do_agente",
      "espelho",
      "pedido_do_cliente",
      "sempre",
    ]);
  });
});

describe("criarTetoDeNotasDoAgente", () => {
  it("sem número, cabe sempre e não consulta o banco", async () => {
    const { pool, query } = poolQueConta(999);
    const t = teto(pool, null);
    t.registrar();
    expect(await t.cabe()).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it("conta só as escolhas do agente, na organização e na conversa, em 24 horas", async () => {
    const { pool, query } = poolQueConta(0);
    await teto(pool, 1).cabe();
    const [sql, params] = query.mock.calls[0]!;
    expect(params).toEqual([ORG, CONVERSA, "escolha_do_agente"]);
    expect(sql).toMatch(/c\.organization_id = \$1/);
    expect(sql).toMatch(/j\.organization_id = c\.organization_id/);
    expect(sql).toMatch(/service_boundary,conversation_id\}' = \$2/);
    expect(sql).toMatch(/c\.motivo_da_voz = \$3/);
    expect(sql).toMatch(/interval '24 hours'/);
  });

  it("abaixo do teto cabe; no teto, não", async () => {
    expect(await teto(poolQueConta(1).pool, 2).cabe()).toBe(true);
    expect(await teto(poolQueConta(2).pool, 2).cabe()).toBe(false);
  });

  it("a nota deste turno conta sem esperar o banco e sem contar em dobro", async () => {
    const { pool, query } = poolQueConta(1);
    const t = teto(pool, 3);
    expect(await t.cabe()).toBe(true);
    t.registrar();
    expect(await t.cabe()).toBe(true);
    t.registrar();
    expect(await t.cabe()).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("se a contagem falhar, responde que não cabe em vez de lançar", async () => {
    const query = vi.fn(async () => {
      throw new Error("banco fora");
    });
    expect(await teto({ query } as never, 5).cabe()).toBe(false);
  });
});

describe("registrarCustoDeVoz", () => {
  const linhas: Array<Record<string, unknown>> = [];
  const supabase = {
    from: () => ({
      insert: async (linha: Record<string, unknown>) => {
        linhas.push(linha);
        return { error: null };
      },
    }),
  } as never;

  beforeEach(() => {
    linhas.length = 0;
  });

  it.each([...MOTIVOS_DA_VOZ, null])("grava motivo_da_voz = %s", async (motivo) => {
    registrarCustoDeVoz({
      supabase,
      organizationId: ORG,
      jobId: null,
      caracteres: 10,
      modelId: "eleven_multilingual_v2",
      motivo,
    });
    await vi.waitFor(() => expect(linhas).toHaveLength(1));
    expect(linhas[0]).toMatchObject({ purpose: "sintese_de_voz", motivo_da_voz: motivo });
  });
});

describe("voz_max_por_conversa na validação", () => {
  const versao = {
    system_prompt: "Atenda quem chegar com calma.",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    credential_id: null,
    channel_session_id: null,
  };

  it.each([null, undefined, 1, 100])("aceita %s", (valor) => {
    expect(versionCreateSchema.safeParse({ ...versao, voz_max_por_conversa: valor }).success).toBe(true);
    expect(versionPatchSchema.safeParse({ voz_max_por_conversa: valor }).success).toBe(true);
  });

  it.each([0, -1, 1.5, 101, "3"])("recusa %s", (valor) => {
    expect(versionCreateSchema.safeParse({ ...versao, voz_max_por_conversa: valor }).success).toBe(false);
    expect(versionPatchSchema.safeParse({ voz_max_por_conversa: valor }).success).toBe(false);
  });
});

describe("o loader do agente publicado", () => {
  it.each([
    [3, 3],
    [null, null],
    [undefined, null],
  ])("lê voz_max_por_conversa %s como %s", async (noBanco, lido) => {
    const query = vi.fn(async () => ({
      rows: [{ agent_id: "a", version_id: "v", tool_ids: [], voz_enabled: true, voz_quando: "agente_decide", voz_max_por_conversa: noBanco }],
    }));
    const config = await loadPublishedAgentConfigById({ query } as never, ORG, "a");
    expect(config?.vozMaxPorConversa).toBe(lido);
  });
});
