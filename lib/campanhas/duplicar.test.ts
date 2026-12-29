/**
 * Regressão (#6886): `duplicarAcao` precisa copiar a mídia anexada (#5310),
 * o destino/atendimento da resposta (funil, etapa e agente — migration 0378) e
 * os números extras do rodízio (`campaign_channel_sessions` — migration 0377),
 * sem herdar agenda, destinatários ou contadores de execução.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { duplicarAcao, type CampanhaCarregada } from "./acoes";

const ORG = "11111111-1111-4111-8111-111111111111";
const CAMP_ORIGEM = "22222222-2222-4222-8222-222222222222";
const CAMP_COPIA = "33333333-3333-4333-8333-333333333333";
const PRINCIPAL = "44444444-4444-4444-8444-444444444444";
const EXTRA_1 = "55555555-5555-4555-8555-555555555555";
const PIPELINE = "66666666-6666-4666-8666-666666666666";
const STAGE = "77777777-7777-4777-8777-777777777777";
const AGENT = "88888888-8888-4888-8888-888888888888";
const AUTOR = "99999999-9999-4999-8999-999999999999";
const CAMINHO_MIDIA = `${ORG}/campaigns/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;

function campanhaBase(overrides: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: CAMP_ORIGEM,
    organization_id: ORG,
    name: "Natal 2026",
    status: "ready",
    channel_session_id: PRINCIPAL,
    message_body: "Boas festas!",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: { com_alguma_tag: ["natal-2026"] },
    audience_version: 2,
    content_version: 3,
    scheduled_at: "2026-12-23T12:00:00.000Z",
    intervalo_segundos: 420,
    intervalo_max_segundos: 600,
    janela_inicio_hora: 9,
    janela_fim_hora: 16,
    teto_diario: 29,
    teto_horario: 7,
    description: "Campanha de fim de ano",
    pipeline_id: PIPELINE,
    stage_id: STAGE,
    agent_id: AGENT,
    message_mode: "text",
    email_subject: null,
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    provider_broadcast_id: null,
    split_messages: false,
    midia_storage_path: CAMINHO_MIDIA,
    midia_media_mime: "image/png",
    midia_media_size_bytes: 2_153_190,
    ...overrides,
  };
}

function adminFalso(opcoes?: {
  extrasOrigem?: string[];
  sessoesValidas?: string[];
  erroAoLerPool?: string;
}) {
  const insertsCampanha: Record<string, unknown>[] = [];
  const insertsPool: Record<string, unknown>[][] = [];
  const consultasPool: string[] = [];

  const admin = {
    from: (tabela: string) => {
      if (tabela === "campaigns") {
        return {
          insert: (payload: Record<string, unknown>) => {
            insertsCampanha.push(payload);
            return {
              select: () => ({
                single: async () => ({ data: { id: CAMP_COPIA }, error: null }),
              }),
            };
          },
        };
      }
      if (tabela === "campaign_channel_sessions") {
        return {
          select: () => ({
            eq: (_c1: string, _v1: string) => ({
              eq: (_c2: string, campanhaId: string) => {
                consultasPool.push(campanhaId);
                if (opcoes?.erroAoLerPool && campanhaId === CAMP_ORIGEM) {
                  return Promise.resolve({ data: null, error: { message: opcoes.erroAoLerPool } });
                }
                const lista =
                  campanhaId === CAMP_ORIGEM
                    ? (opcoes?.extrasOrigem ?? []).map((channel_session_id) => ({
                        channel_session_id,
                      }))
                    : [];
                return Promise.resolve({ data: lista, error: null });
              },
            }),
          }),
          insert: async (rows: Record<string, unknown>[]) => {
            insertsPool.push(rows);
            return { error: null };
          },
          delete: () => ({
            eq: () => ({
              eq: () => ({
                in: async () => ({ error: null }),
              }),
            }),
          }),
        };
      }
      if (tabela === "channel_sessions") {
        return {
          select: () => ({
            eq: () => ({
              in: async (_col: string, ids: string[]) => ({
                data: ids
                  .filter((id) => (opcoes?.sessoesValidas ?? ids).includes(id))
                  .map((id) => ({ id })),
                error: null,
              }),
            }),
          }),
        };
      }
      throw new Error(`tabela inesperada no dublê: ${tabela}`);
    },
  } as unknown as SupabaseClient;

  return { admin, insertsCampanha, insertsPool, consultasPool };
}

describe("duplicarAcao — mídia, destino/agente e pool extra (#6886)", () => {
  it("copia mídia anexada, funil, etapa e agente sem herdar agenda ou execução", async () => {
    const { admin, insertsCampanha } = adminFalso();

    const r = await duplicarAcao(admin, campanhaBase(), AUTOR);

    expect(r).toEqual({ ok: true, id: CAMP_COPIA });
    expect(insertsCampanha).toHaveLength(1);
    const gravado = insertsCampanha[0]!;
    expect(gravado.midia_storage_path).toBe(CAMINHO_MIDIA);
    expect(gravado.midia_media_mime).toBe("image/png");
    expect(gravado.midia_media_size_bytes).toBe(2_153_190);
    expect(gravado.pipeline_id).toBe(PIPELINE);
    expect(gravado.stage_id).toBe(STAGE);
    expect(gravado.agent_id).toBe(AGENT);
    expect(gravado).not.toHaveProperty("scheduled_at");
    expect(gravado).not.toHaveProperty("started_at");
    expect(gravado).not.toHaveProperty("status");
  });

  it("copia os números extras do rodízio (campaign_channel_sessions) sem incluir o principal", async () => {
    const { admin, insertsPool } = adminFalso({
      extrasOrigem: [EXTRA_1, PRINCIPAL],
      sessoesValidas: [EXTRA_1],
    });

    const r = await duplicarAcao(admin, campanhaBase(), AUTOR);

    expect(r).toEqual({ ok: true, id: CAMP_COPIA });
    expect(insertsPool).toHaveLength(1);
    expect(insertsPool[0]).toEqual([
      {
        organization_id: ORG,
        campaign_id: CAMP_COPIA,
        channel_session_id: EXTRA_1,
      },
    ]);
  });

  it("não consulta o pool em campanha de e-mail e preserva a cópia se ler o pool falhar", async () => {
    const email = adminFalso();
    const rEmail = await duplicarAcao(
      email.admin,
      campanhaBase({ channel_session_id: null, message_mode: "email", midia_storage_path: null, midia_media_mime: null, midia_media_size_bytes: null }),
      AUTOR,
    );
    expect(rEmail).toEqual({ ok: true, id: CAMP_COPIA });
    expect(email.consultasPool).toHaveLength(0);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const comErro = adminFalso({ erroAoLerPool: "falha simulada" });
    const rErro = await duplicarAcao(comErro.admin, campanhaBase(), AUTOR);
    warnSpy.mockRestore();
    expect(rErro).toEqual({ ok: true, id: CAMP_COPIA });
  });
});
