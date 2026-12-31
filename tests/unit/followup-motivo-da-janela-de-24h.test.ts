/**
 * O MOTIVO DO CANCELAMENTO DIZ QUE FOI A JANELA DE 24 HORAS.
 *
 * ## O defeito
 *
 * No canal oficial, texto livre não sai com a janela de 24 h fechada
 * (`messaging_window_closed`). O passo COM mídia já dizia isso no dossiê; o de
 * texto puro e o escrito pela IA encerravam a inscrição com frases genéricas
 * ("O envio foi recusado pelas regras do atendimento." e "O assistente concluiu
 * este passo sem enviar uma mensagem."). Quem opera não descobria que bastava um
 * modelo aprovado no passo.
 *
 * ## O que este arquivo prende
 *
 * - os DOIS caminhos (texto fixo e mensagem da IA) gravam o motivo da janela;
 * - veto de outra trava continua com o texto de hoje;
 * - a frase tem espanhol no dicionário.
 *
 * O que NÃO muda: a inscrição continua encerrando — aqui só se conserta o motivo.
 * O turno do texto fixo é o de verdade; `runBeforeSend` é dublê, e nada aqui usa
 * Postgres real.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MOTIVO_DA_JANELA_DE_24H_FECHADA,
  MOTIVO_DO_PASSO_SEM_ENVIO,
  resultadoDoEnvioDoFollowup,
} from "@/lib/agent-engine/edge/crm/send-ledger";
import type { JobRow } from "@/lib/agent-engine/queue/queue";
import { DICIONARIO } from "@/lib/i18n/dicionario";

const { veto } = vi.hoisted(() => ({ veto: { code: "messaging_window_closed" } }));
vi.mock("@/lib/agent-engine/guardrails/before-send", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/guardrails/before-send")>()),
  runBeforeSend: vi.fn(async () => ({ status: "vetoed", code: veto.code, reason: "vetado", trace: [] })),
}));
vi.mock("@/lib/agent-engine/agent/human-handoff", () => ({ isLeadInHandoff: vi.fn(async () => false) }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));

const AGORA = new Date("2026-11-30T12:00:00Z");
const boundary = {
  organization_id: "org-1",
  contact_id: "lead-1",
  conversation_id: "conversa-1",
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

const job = {
  id: "job-1",
  organization_id: "org-1",
  contact_id: "lead-1",
  kind: "followup_turn",
  source_event_id: null,
  payload: {
    followup_enrollment_id: "11111111-1111-4111-8111-111111111111",
    node_id: "a1",
    purpose: "send_message",
    fixed_body: "Oi! Ainda quer seguir com o orçamento?",
    service_boundary: boundary,
  },
  status: "running",
  priority: 0,
  run_after: AGORA,
  attempts: 1,
  max_attempts: 3,
  last_error: null,
  locked_by: "w1",
  locked_at: AGORA,
  created_at: AGORA,
} as JobRow;

/** Pool mínimo do turno: canal oficial, cliente sem escrever há 30 h. */
function poolDoTurno() {
  const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
    if (sql.includes("d.fechada_em::text")) return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    if (/from channel_sessions s/.test(sql)) {
      return { rows: [{ provider: "meta_cloud", last_inbound_at: new Date(AGORA.getTime() - 30 * 3_600_000) }] };
    }
    if (/from conversations/.test(sql)) {
      return { rows: [{ id: "conversa-1", channel_session_id: "canal-1", archived_at: null }] };
    }
    if (sql.includes("select current_node_id, status from followup_enrollments")) {
      return { rows: [{ current_node_id: "a1", status: "active" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  return { query } as never;
}

let criarHandler: typeof import("@/lib/agent-engine/agent/followup-turn").createFollowupTurnHandler;
beforeAll(async () => {
  ({ createFollowupTurnHandler: criarHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);
beforeEach(() => {
  veto.code = "messaging_window_closed";
});

async function desfechoDoTextoFixo() {
  const completeFollowupTurn = vi.fn(async (..._args: unknown[]) => undefined);
  await criarHandler({
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    clock: () => AGORA,
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    channel: () => ({ send: vi.fn() }),
    completeFollowupTurn,
  } as never)(job, poolDoTurno(), { workerId: "w1" });
  expect(completeFollowupTurn).toHaveBeenCalledOnce();
  return (completeFollowupTurn.mock.calls[0]![1] as { result: unknown }).result;
}

describe("passo de texto fixo vetado pela janela de 24 h", () => {
  it("encerra dizendo que foi a janela", async () => {
    expect(await desfechoDoTextoFixo()).toEqual({ kind: "skipped", reason: MOTIVO_DA_JANELA_DE_24H_FECHADA });
  });

  it("veto de outra trava continua com o texto de hoje", async () => {
    veto.code = "opted_out";
    expect(await desfechoDoTextoFixo()).toEqual({
      kind: "skipped",
      reason: "O envio foi recusado pelas regras do atendimento.",
    });
  });
});

describe("passo escrito pela IA vetado pela janela de 24 h", () => {
  const poolDoLedger = (vetoed_code: string) =>
    ({
      query: vi.fn(async (sql: string) => ({
        rows: /from before_send_traces/.test(sql) ? [{ vetoed_code, trace: [] }] : [],
      })),
    }) as never;

  it("encerra dizendo que foi a janela", async () => {
    expect(await resultadoDoEnvioDoFollowup(poolDoLedger("messaging_window_closed"), "org-1", "job-1")).toEqual({
      kind: "skipped",
      reason: MOTIVO_DA_JANELA_DE_24H_FECHADA,
    });
  });

  it("veto de outra trava continua com o texto de hoje", async () => {
    expect(await resultadoDoEnvioDoFollowup(poolDoLedger("daily_cap"), "org-1", "job-1")).toEqual({
      kind: "skipped",
      reason: MOTIVO_DO_PASSO_SEM_ENVIO,
    });
  });
});

it("a frase do motivo tem espanhol no dicionário", () => {
  expect(DICIONARIO[MOTIVO_DA_JANELA_DE_24H_FECHADA]?.es).toBeTruthy();
});
