/**
 * Testes unitários de `agendarAcao` (#6145, saída 3).
 *
 * Cobre os dois pontos de servidor apontados no desenho de 23/12:
 * 1. Ao agendar uma campanha pausada por falha, `failure_code` e
 *    `failure_detail` precisam ser limpos (como `iniciarAcao` já faz), senão
 *    "Último problema" continua no cabeçalho.
 * 2. Campanhas com modelo aprovado precisam revalidar o modelo antes de gravar
 *    `status = "scheduled"` (como `iniciarAcao` já faz).
 * 3. Datas no passado ou iguais a `agora` continuam devolvendo 422.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  conferirModeloDaCampanha: vi.fn(),
}));

vi.mock("./modelo-da-conexao", () => ({
  conferirModeloDaCampanha: mocks.conferirModeloDaCampanha,
}));

import { agendarAcao, type CampanhaCarregada } from "./acoes";

const ORG = "11111111-1111-4111-8111-111111111111";
const CAMPANHA = "22222222-2222-4222-8222-222222222222";
const CANAL = "33333333-3333-4333-8333-333333333333";

function campanhaBase(overrides: Partial<CampanhaCarregada> = {}): CampanhaCarregada {
  return {
    id: CAMPANHA,
    organization_id: ORG,
    name: "Campanha de Natal",
    status: "paused",
    channel_session_id: CANAL,
    message_body: "Olá {{nome}}",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    audience_version: 1,
    content_version: 1,
    scheduled_at: null,
    intervalo_segundos: null,
    intervalo_max_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    description: null,
    pipeline_id: null,
    stage_id: null,
    agent_id: null,
    message_mode: "text",
    email_subject: null,
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    provider_broadcast_id: null,
    split_messages: false,
    midia_storage_path: null,
    midia_media_mime: null,
    midia_media_size_bytes: null,
    ...overrides,
  };
}

function adminFalso() {
  const updates: Record<string, unknown>[] = [];
  const admin = {
    from: (tabela: string) => {
      if (tabela === "campaigns") {
        return {
          update: (payload: Record<string, unknown>) => {
            updates.push(payload);
            return {
              eq: () => ({
                eq: () => ({
                  select: async () => ({ data: [{ id: CAMPANHA }], error: null }),
                }),
              }),
            };
          },
        };
      }
      throw new Error(`Tabela inesperada no teste: ${tabela}`);
    },
  } as unknown as SupabaseClient;

  return { admin, updates };
}

beforeEach(() => {
  mocks.conferirModeloDaCampanha.mockReset();
});

describe("agendarAcao", () => {
  const agora = new Date("2026-12-28T15:00:00.000Z");
  const futuro = new Date("2026-12-30T12:00:00.000Z");

  it("limpa failure_code, failure_detail e paused_at ao agendar campanha pausada", async () => {
    const { admin, updates } = adminFalso();
    const res = await agendarAcao(admin, campanhaBase({ status: "paused" }), futuro, agora);

    expect(res).toEqual({ ok: true });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual({
      status: "scheduled",
      scheduled_at: futuro.toISOString(),
      paused_at: null,
      failure_code: null,
      failure_detail: null,
    });
  });

  it("rejeita campanha com modelo aprovado quando a conferência do modelo falha", async () => {
    mocks.conferirModeloDaCampanha.mockResolvedValue({
      ok: false,
      codigo: "campanha_modelo_indisponivel",
      mensagem: "O modelo foi pausado pela plataforma.",
    });

    const { admin, updates } = adminFalso();
    const res = await agendarAcao(
      admin,
      campanhaBase({
        status: "ready",
        message_mode: "template",
        provider_template_name: "boas_vindas",
        provider_template_language: "pt_BR",
        provider_template_variables: {},
      }),
      futuro,
      agora,
    );

    expect(mocks.conferirModeloDaCampanha).toHaveBeenCalledTimes(1);
    expect(res).toEqual({
      ok: false,
      codigo: "campanha_modelo_indisponivel",
      mensagem: "O modelo foi pausado pela plataforma.",
      status: 422,
    });
    expect(updates).toHaveLength(0);
  });

  it("recusa data no passado ou igual a agora com 422", async () => {
    const { admin, updates } = adminFalso();
    const passado = new Date("2026-12-28T14:59:00.000Z");

    const resPassado = await agendarAcao(admin, campanhaBase({ status: "ready" }), passado, agora);
    const resAgora = await agendarAcao(admin, campanhaBase({ status: "ready" }), agora, agora);

    expect(resPassado).toMatchObject({ ok: false, codigo: "campanha_agenda_invalida", status: 422 });
    expect(resAgora).toMatchObject({ ok: false, codigo: "campanha_agenda_invalida", status: 422 });
    expect(updates).toHaveLength(0);
  });
});
