import { describe, expect, it } from "vitest";

import {
  SLUG_ETAPA_INTERESSE_REAL,
  SLUG_ETAPA_SEM_RESPOSTA,
  decideMovimentoPelaNota,
  moverLeadPelaNota,
} from "@/lib/leads/movimento-pela-nota";
import { recalculaScoreDoLead } from "@/lib/leads/score-writer";
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import type { ScoreBand } from "@/lib/kanban/score-band";

/**
 * O teste da AÇÃO (issue #5347, parte 1): a faixa nova move o card UMA vez;
 * contatado sem resposta recebe a etapa; o recálculo sem mudança não move de
 * novo — as três asserções que a issue pede, na ordem em que ela as pede.
 *
 * O banco é um `Queryable` falso com ESTADO (o `stage_id` do lead muda de
 * verdade entre as chamadas): a idempotência deste módulo é justamente "a
 * segunda rodada não encontra o padrão", e um mock sem estado provaria a
 * decisão pura, não o comportamento repetido. A decisão pura também é presa
 * à parte, porque ela é a regra que o caminho escrito respeita ou trai.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const PIPELINE = "44444444-4444-4444-8444-444444444444";
const ORIGEM = "55555555-5555-4555-8555-555555555555";
const INTERESSE = "66666666-6666-4666-8666-666666666666";
const SEM_RESPOSTA = "77777777-7777-4777-8777-777777777777";

interface FakeBanco {
  db: Queryable;
  /** A tabela que este teste observa: o estágio atual do card. */
  stageId: string;
  updateDeStage: number;
  atividades: Array<{ type: string; reason: string; actor_kind: string }>;
}

function bancoFake(opts: {
  /** Etapas que o TENANT declarou (slug → id). Ausente = funil mudo. */
  etapas?: Record<string, string>;
  /** Estado da conversa do contato (contatado? respondeu?). */
  conversa?: { outbound: boolean; inbound: boolean };
  /** A faixa JÁ GRAVADA em crm_lead_scores (a lida pelo score-writer). */
  bandAnterior?: ScoreBand | null;
  status?: "open" | "won" | "lost";
}): FakeBanco {
  const etapas = opts.etapas ?? {};
  const estado = {
    stageId: ORIGEM,
    updateDeStage: 0,
    atividades: [] as FakeBanco["atividades"],
    bandGravada: opts.bandAnterior ?? null,
  };

  const db: Queryable = {
    async query<R extends { [k: string]: unknown }>(text: string, values?: unknown[]) {
      const sql = text.replace(/\s+/g, " ").trim();
      const v = (values ?? []) as unknown[];

      // A leitura do lead pelo score-writer (o SELECT largo começa assim).
      if (sql.startsWith("select l.status, l.contact_id, l.pipeline_id, l.stage_id")) {
        return {
          rows: [
            {
              status: opts.status ?? "open",
              contact_id: CONTATO,
              pipeline_id: PIPELINE,
              stage_id: estado.stageId,
              last_activity_at: new Date(Date.now() - 3_600_000).toISOString(),
              created_at: new Date(Date.now() - 86_400_000).toISOString(),
              expected_duration_hours: 24,
              qualification: { budget: "10k", authority: "dono", need: "sim" },
              checkpoint_id: "88888888-8888-4888-8888-888888888888",
              commitments: ["manda proposta", "liga sexta"],
              objections: [],
              band_anterior: estado.bandGravada,
            },
          ],
          rowCount: 1,
        } as unknown as { rows: R[] };
      }
      // As leituras do score-writer que não interessam ao movimento: agenda,
      // idioma, gravação da nota.
      if (sql.includes("calendar_appointments")) return { rows: [], rowCount: 0 } as unknown as { rows: R[] };
      if (sql.includes("from organizations")) {
        return { rows: [{ settings: {}, locale: "pt-BR" }], rowCount: 1 } as unknown as { rows: R[] };
      }
      if (sql.startsWith("insert into crm_lead_scores")) {
        estado.bandGravada = (v[5] as ScoreBand | null) ?? null;
        return { rows: [], rowCount: 1 } as unknown as { rows: R[] };
      }
      // As do módulo de movimento:
      if (sql.startsWith("select id, slug from crm_stages")) {
        const slugsPedicados = (v[2] ?? []) as string[];
        return {
          rows: Object.entries(etapas)
            .filter(([slug]) => slugsPedicados.includes(slug))
            .map(([slug, id]) => ({ id, slug })),
          rowCount: 1,
        } as unknown as { rows: R[] };
      }
      if (sql.includes("from conversations")) {
        const c = opts.conversa ?? { outbound: false, inbound: false };
        return {
          rows: [{ contatado: c.outbound || null, respondeu: c.inbound || null }],
          rowCount: 1,
        } as unknown as { rows: R[] };
      }
      if (sql.startsWith("update crm_leads")) {
        const [, stageEsperado, novoStage] = v as [string, string, string];
        // A trava otimista real: só casa se o card AINDA está na origem.
        if (estado.stageId !== stageEsperado) return { rows: [], rowCount: 0 } as unknown as { rows: R[] };
        estado.stageId = novoStage;
        estado.updateDeStage += 1;
        return { rows: [{ id: LEAD }], rowCount: 1 } as unknown as { rows: R[] };
      }
      if (sql.startsWith("select name from crm_stages")) {
        return { rows: [{ name: "Etapa" }], rowCount: 1 } as unknown as { rows: R[] };
      }
      if (sql.startsWith("insert into crm_lead_activities")) {
        estado.atividades.push({
          type: v[3] as string,
          reason: v[9] as string,
          actor_kind: v[6] as string,
        });
        return { rows: [], rowCount: 1 } as unknown as { rows: R[] };
      }
      throw new Error(`SQL inesperado no fake: ${sql.slice(0, 80)}`);
    },
  } as Queryable;

  return { db, get stageId() {
    return estado.stageId;
  }, get updateDeStage() {
    return estado.updateDeStage;
  }, atividades: estado.atividades } as FakeBanco;
}

/**
 * O primeiro item, com a guarda que o `noUncheckedIndexedAccess` exige: sem
 * ela `atividades[0]` é `T | undefined` e o typecheck fica vermelho (TS2532).
 * Guarda de verdade, não `!`: lista vazia estoura aqui, alto e claro, em vez de
 * virar `undefined` silencioso dentro da asserção.
 */
function primeiro<T>(itens: readonly T[]): T {
  const item = itens[0];
  if (item === undefined) throw new Error("esperava ao menos um item na lista");
  return item;
}

const ETAPAS_TENANT = {
  [SLUG_ETAPA_INTERESSE_REAL]: INTERESSE,
  [SLUG_ETAPA_SEM_RESPOSTA]: SEM_RESPOSTA,
};

describe("movimento do card pela nota (#5347 parte 1)", () => {
  it("a faixa nova move o card UMA vez, e o recálculo sem mudança não move de novo", async () => {
    const b = bancoFake({ etapas: ETAPAS_TENANT, bandAnterior: "morno", conversa: { outbound: true, inbound: true } });

    // Recálculo 1: a faixa mudou para quente → o card anda para `interesse-real`.
    const r1 = await moverLeadPelaNota(b.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: ORIGEM,
      bandAnterior: "morno",
      bandNova: "quente",
    });
    expect(r1).toEqual({ moveu: true, motivo: "movido" });
    expect(b.stageId).toBe(INTERESSE);
    expect(b.updateDeStage).toBe(1);
    expect(b.atividades).toHaveLength(1);
    expect(primeiro(b.atividades).actor_kind).toBe("system");

    // Recálculo 2 (a mesma passada de score-writer no turno seguinte): faixa
    // QUENTE que continua quente e já está na etapa de destino → nada.
    const r2 = await moverLeadPelaNota(b.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: b.stageId,
      bandAnterior: "quente",
      bandNova: "quente",
    });
    expect(r2.moveu).toBe(false);
    expect(b.updateDeStage).toBe(1); // o UPDATE não rodou uma segunda vez
    expect(b.atividades).toHaveLength(1);
  });

  it("contatado sem resposta recebe a etapa, e quem respondeu não", async () => {
    const semResposta = bancoFake({
      etapas: ETAPAS_TENANT,
      bandAnterior: null,
      conversa: { outbound: true, inbound: false },
    });
    const r = await moverLeadPelaNota(semResposta.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: ORIGEM,
      bandAnterior: null,
      bandNova: "morno",
    });
    expect(r).toEqual({ moveu: true, motivo: "movido" });
    expect(semResposta.stageId).toBe(SEM_RESPOSTA);
    // Segunda passada, mesma situação: o card JÁ está na etapa.
    await moverLeadPelaNota(semResposta.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: semResposta.stageId,
      bandAnterior: "morno",
      bandNova: "morno",
    });
    expect(semResposta.updateDeStage).toBe(1);

    // O contrapeso: contatado QUE RESPONDEU não vai para a vala.
    const respondeu = bancoFake({
      etapas: ETAPAS_TENANT,
      bandAnterior: null,
      conversa: { outbound: true, inbound: true },
    });
    const r2 = await moverLeadPelaNota(respondeu.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: ORIGEM,
      bandAnterior: null,
      bandNova: "morno",
    });
    expect(r2.moveu).toBe(false);
    expect(respondeu.stageId).toBe(ORIGEM);
  });

  it("funil sem as etapas declaradas não muda de comportamento nenhum", async () => {
    const b = bancoFake({ etapas: {}, conversa: { outbound: true, inbound: false } });
    const r = await moverLeadPelaNota(b.db, ORG, {
      leadId: LEAD,
      contactId: CONTATO,
      pipelineId: PIPELINE,
      stageId: ORIGEM,
      bandAnterior: "morno",
      bandNova: "quente",
    });
    expect(r).toEqual({ moveu: false, motivo: "sem_etapa" });
    expect(b.stageId).toBe(ORIGEM);
  });

  it("o recálculo pela porta do score-writer move o card (a nota deixa de ser enfeite)", async () => {
    const b = bancoFake({ etapas: ETAPAS_TENANT, bandAnterior: "morno", conversa: { outbound: true, inbound: true } });
    const res = await recalculaScoreDoLead(b.db, ORG, LEAD);
    expect(res.gravou).toBe(true);
    // BANT 3 campos + 2 compromissos + recência em dia = 79: a travessia
    // morno→quente está CONFIRMADA (≥ 75), e é o caminho de produção inteiro
    // que o teste prende — nota recalculada, faixa mudou, card andou UMA vez.
    expect(res).toEqual({ leadId: LEAD, gravou: true, moveu: true });
    expect(b.stageId).toBe(INTERESSE);
    expect(b.updateDeStage).toBe(1);
    expect(primeiro(b.atividades).actor_kind).toBe("system");
  });

  it("a decisão pura: histerese de destino — quente vence sem-resposta, e já-está-la cancela as duas", () => {
    const base = {
      stageAtual: ORIGEM,
      etapaInteresseReal: INTERESSE,
      etapaSemResposta: SEM_RESPOSTA,
      contatadoSemResposta: false,
    };
    // Faixa que PAROU em quente (anterior já quente): não é travessia, não move.
    expect(decideMovimentoPelaNota({ ...base, bandAnterior: "quente", bandNova: "quente" })).toBeNull();
    // O card já em interesse-real, agora também sem-resposta: não é puxado de volta.
    expect(
      decideMovimentoPelaNota({
        ...base,
        stageAtual: INTERESSE,
        bandAnterior: "quente",
        bandNova: "quente",
        contatadoSemResposta: true,
      }),
    ).toBeNull();
    // Descida morno→quente com destino vago: a travessia move.
    expect(
      decideMovimentoPelaNota({ ...base, bandAnterior: "morno", bandNova: "quente" }),
    ).toEqual({ etapaId: INTERESSE, motivo: "faixa_quente" });
    // Nota apagada (bandNova null) não move por faixa; a sem-resposta segue valendo.
    expect(
      decideMovimentoPelaNota({ ...base, bandAnterior: "quente", bandNova: null, contatadoSemResposta: true }),
    ).toEqual({ etapaId: SEM_RESPOSTA, motivo: "contatado_sem_resposta" });
  });
});
