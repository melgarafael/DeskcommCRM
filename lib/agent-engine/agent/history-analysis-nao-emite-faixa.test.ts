/**
 * A ANÁLISE DO HISTÓRICO IMPORTADO ANOTA A NOTA E NÃO ACORDA REGRA (#5354).
 *
 * O escritor da nota (`recalculaScoreDoLead`) emite `lead.score_band_changed`
 * quando a faixa muda, e a PRIMEIRA nota de um negócio é uma mudança ("sem
 * nota" → alguma faixa). A análise retroativa do histórico chama o mesmo
 * escritor para clientes que nunca tiveram nota. Sem a opção
 * `emitirMudancaDeFaixa: false` na chamada, uma regra "faixa mudou → enviar
 * WhatsApp" dispararia para cliente antigo a partir de uma tela que só lê e
 * anota.
 *
 * Aqui o escritor é o REAL (não há `vi.mock` de `score-writer`): o que se mede
 * é o que chega ao banco, não o argumento que o handler passou. O mesmo banco
 * de mentira serve aos dois lados — a análise (não emite) e a escrita normal
 * (emite) —, então o zero da primeira não é um banco que não enxerga evento.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GATILHO_FAIXA_MUDOU } from "@/lib/automation/gatilho-de-faixa";
import { recalculaScoreDoLead } from "@/lib/leads/score-writer";

import type { JobRow, Queryable } from "../queue/queue";
import type { InboundTurnDeps } from "./inbound-turn";
import { createHistoryAnalysisHandler } from "./history-analysis";

const mocks = vi.hoisted(() => ({
  runModelCall: vi.fn(),
  insertCheckpoint: vi.fn(),
  applyLeadStateUpdate: vi.fn(),
}));

vi.mock("../edge/llm/run-model-call", () => ({ runModelCall: mocks.runModelCall }));
vi.mock("./abertura/checkpoint", () => ({ insertCheckpoint: mocks.insertCheckpoint }));
vi.mock("./lead-state", () => ({ applyLeadStateUpdate: mocks.applyLeadStateUpdate }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const IMPORTACAO = "33333333-3333-4333-8333-333333333333";
const CONVERSA = "44444444-4444-4444-8444-444444444444";
const MENSAGEM = "55555555-5555-4555-8555-555555555555";
const NEGOCIO = "66666666-6666-4666-8666-666666666666";

const job: JobRow = {
  id: "77777777-7777-4777-8777-777777777777",
  organization_id: ORG,
  contact_id: CONTATO,
  kind: "history_analysis",
  source_event_id: null,
  payload: { importacao_id: IMPORTACAO, conversation_id: CONVERSA },
  status: "running",
  priority: 140,
  run_after: new Date("2026-11-05T22:00:00Z"),
  attempts: 1,
  max_attempts: 3,
  last_error: null,
  locked_by: "worker-1",
  locked_at: new Date("2026-11-05T22:00:00Z"),
  created_at: new Date("2026-11-05T22:00:00Z"),
};

function dependencias(): InboundTurnDeps {
  return {
    llmCfg: {},
    crmCfg: {},
    knobs: {},
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as InboundTurnDeps;
}

/**
 * Um negócio aberto que NUNCA teve nota (`band_anterior` nula) — o caso do
 * cliente antigo importado. Conta as gravações da nota e os eventos emitidos.
 */
function bancoDeClienteSemNota() {
  const eventos: string[] = [];
  let notasGravadas = 0;
  let faixa: string | null = null;

  const query = async (texto: string, valores: unknown[] = []) => {
    const t = texto.replace(/\s+/g, " ").trim();
    if (t === "begin" || t === "commit" || t === "rollback") return { rows: [], rowCount: 0 };
    if (t.includes("fn_historico_analise_motivo_para_pular")) return { rows: [{ motivo: null }], rowCount: 1 };
    // A leitura do ESCRITOR (com alias `l`) vem antes da do handler: as duas
    // contêm "from crm_leads".
    if (t.includes("from crm_leads l")) {
      return {
        rows: [
          {
            status: "open",
            contact_id: CONTATO,
            last_activity_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
            expected_duration_hours: 72,
            qualification: { need: "precisa de 500 cadeiras antes da alta temporada" },
            checkpoint_id: "88888888-8888-4888-8888-888888888888",
            commitments: ["enviar a proposta revisada até sexta"],
            objections: [],
            band_anterior: faixa,
          },
        ],
        rowCount: 1,
      };
    }
    if (t.includes("from crm_leads")) {
      return {
        rows: [
          {
            id: NEGOCIO,
            organization_id: ORG,
            pipeline_id: "99999999-9999-4999-8999-999999999999",
            status: "open",
            last_activity_at: null,
            created_at: "2026-11-01T00:00:00Z",
          },
        ],
        rowCount: 1,
      };
    }
    if (t.includes("from calendar_appointments")) return { rows: [], rowCount: 0 };
    if (t.includes("select settings from organizations")) return { rows: [{ settings: {} }], rowCount: 1 };
    if (t.includes("select locale from organizations")) return { rows: [{ locale: "pt-BR" }], rowCount: 1 };
    if (t.includes("insert into crm_lead_scores")) {
      notasGravadas += 1;
      faixa = valores[5] as string;
      return { rows: [], rowCount: 1 };
    }
    if (t.includes("select public.emit_event")) {
      eventos.push(valores[0] as string);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`consulta inesperada no client: ${t.slice(0, 80)}`);
  };

  const client = { query, release: vi.fn() };
  const pool = {
    query: async (texto: string) => {
      if (texto.includes("from lead_checkpoints")) return { rows: [] };
      if (texto.includes("fn_historico_analise_motivo_para_pular")) return { rows: [{ motivo: null }] };
      if (texto.includes("from messages")) {
        return {
          rows: [{ id: MENSAGEM, direction: "inbound", sent_at: "2026-11-01T00:00:00Z", body: "Preciso de 500 cadeiras" }],
        };
      }
      throw new Error(`consulta inesperada no pool: ${texto.slice(0, 80)}`);
    },
    connect: async () => client,
  };

  return {
    pool,
    db: client as unknown as Queryable,
    eventos,
    notasGravadas: () => notasGravadas,
    faixaGravada: () => faixa,
    forcaFaixa: (outra: string) => {
      faixa = outra;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runModelCall.mockResolvedValue({
    result: {
      text: JSON.stringify({
        commitments: ["Enviar proposta"],
        objections: [],
        next_action: "Preparar proposta de 500 cadeiras",
        rolling_summary: "Cliente pediu 500 cadeiras.",
        qualification: { budget: null, authority: null, need: "500 cadeiras", timeline: null },
        evidence_message_ids: [MENSAGEM],
      }),
    },
  });
  mocks.applyLeadStateUpdate.mockResolvedValue({ ok: true });
});

describe("análise do histórico importado × gatilho da faixa da nota", () => {
  it("grava a primeira nota do cliente antigo e não emite a mudança de faixa", async () => {
    const banco = bancoDeClienteSemNota();

    await createHistoryAnalysisHandler(dependencias())(job, banco.pool as never, { workerId: "worker-1" });

    expect(banco.notasGravadas()).toBe(1);
    expect(banco.faixaGravada()).not.toBeNull();
    expect(banco.eventos).toEqual([]);
  });

  it("controle: a escrita normal, no mesmo banco e para o mesmo cliente sem nota, emite", async () => {
    const banco = bancoDeClienteSemNota();

    await recalculaScoreDoLead(banco.db, ORG, NEGOCIO);

    expect(banco.notasGravadas()).toBe(1);
    expect(banco.eventos).toEqual([GATILHO_FAIXA_MUDOU]);
  });

  it("a faixa que a análise gravou vira a anterior: a próxima mudança ao vivo emite uma vez", async () => {
    const banco = bancoDeClienteSemNota();
    await createHistoryAnalysisHandler(dependencias())(job, banco.pool as never, { workerId: "worker-1" });
    expect(banco.eventos).toEqual([]);

    // Mesmos sinais, mesma faixa: recálculo ao vivo não é acontecimento.
    await recalculaScoreDoLead(banco.db, ORG, NEGOCIO);
    expect(banco.eventos).toEqual([]);

    // A faixa gravada deixa de ser a que a fórmula devolve: é uma mudança.
    banco.forcaFaixa(banco.faixaGravada() === "frio" ? "quente" : "frio");
    await recalculaScoreDoLead(banco.db, ORG, NEGOCIO);
    expect(banco.eventos).toEqual([GATILHO_FAIXA_MUDOU]);
  });
});
