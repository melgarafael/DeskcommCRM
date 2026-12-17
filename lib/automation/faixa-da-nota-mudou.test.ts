/**
 * A MUDANÇA DE FAIXA É UM ACONTECIMENTO — uma vez por mudança (#5354).
 *
 * O defeito que este teste prende: a nota e a faixa eram calculadas, mas nada
 * acontecia quando o cliente passava de morno para quente. O card só andava
 * quando alguém lembrava de arrastar. Aqui se prova o emissor no PONTO DA
 * GRAVAÇÃO (`recalculaScoreDoLead`), com o banco de mentira no lugar do pool:
 *
 *   1. a primeira nota emite, com `band_anterior` NULA (nasceu quente ≠ virou
 *      quente, e a regra precisa saber a diferença);
 *   2. recalcular a MESMA faixa não emite de novo (idempotência — recálculo não
 *      é acontecimento, e sem isso a regra dispararia a cada turno);
 *   3. faixa diferente emite, com a anterior e a nova no payload.
 *
 * A conta da faixa é a REAL (`calculaScore`) com os mesmos sinais nas três
 * chamadas: o teste não escolhe o número, ele lê o que a fórmula devolve. O que
 * ele controla é a faixa GRAVADA — que é exatamente o "antes" que o escritor lê.
 */
import { describe, expect, it } from "vitest";

import {
  ENTIDADE_DO_GATILHO_DE_FAIXA,
  GATILHO_FAIXA_MUDOU,
  eventoDeMudancaDeFaixa,
} from "@/lib/automation/gatilho-de-faixa";
import { ENTIDADE_ESPERADA_POR_GATILHO } from "@/lib/schemas/webhooks";
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import type { ScoreBand } from "@/lib/kanban/score-band";
import { recalculaScoreDoLead } from "@/lib/leads/score-writer";

const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";

interface EventoGravado {
  eventType: string;
  entityKind: string;
  entityId: string;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  organizationId: string;
}

/**
 * O banco de mentira com UMA coluna de verdade: a faixa gravada.
 *
 * As outras consultas do escritor (lead, agenda, locale) devolvem linhas
 * fixas; o upsert do score atualiza a faixa, e o evento é capturado em vez de
 * inserido. É o suficiente para provar a decisão sem Postgres.
 */
function bancoComFaixa(inicial: ScoreBand | null) {
  const eventos: EventoGravado[] = [];
  let faixa = inicial;

  const consulta = async (texto: string, valores: unknown[] = []) => {
    const t = texto.replace(/\s+/g, " ");
    if (t.includes("from crm_leads l")) {
      return {
        rows: [
          {
            status: "open",
            contact_id: CONTATO,
            last_activity_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
            expected_duration_hours: 72,
            qualification: {
              budget: "tem verba aprovada para este trimestre",
              authority: "é o sócio que decide a compra",
              need: "precisa resolver a operação antes da alta temporada",
              timing: "quer começar em duas semanas",
            },
            checkpoint_id: "44444444-4444-4444-8444-444444444444",
            commitments: ["enviar a proposta revisada até sexta"],
            objections: ["acha o preço alto, mas pediu desconto na implantação"],
            band_anterior: faixa,
          },
        ],
        rowCount: 1,
      };
    }
    if (t.includes("from calendar_appointments")) return { rows: [], rowCount: 0 };
    if (t.includes("select settings from organizations")) {
      return { rows: [{ settings: {} }], rowCount: 1 };
    }
    if (t.includes("select locale from organizations")) {
      return { rows: [{ locale: "pt-BR" }], rowCount: 1 };
    }
    if (t.includes("insert into crm_lead_scores")) {
      // $6 é a faixa calculada — o que este escritor acabou de gravar.
      faixa = valores[5] as ScoreBand;
      return { rows: [], rowCount: 1 };
    }
    if (t.includes("select public.emit_event")) {
      // O evento sai pelo RPC do banco — nunca por `insert into event_log`
      // direto — para o `emit_event` carimbar `service_origin` pelo par
      // `(lead.score_band_changed, crm_lead)` em `fn_service_event_contact`.
      eventos.push({
        eventType: valores[0] as string,
        entityKind: valores[1] as string,
        entityId: valores[2] as string,
        payload: JSON.parse(valores[3] as string) as Record<string, unknown>,
        metadata: JSON.parse(valores[4] as string) as Record<string, unknown>,
        organizationId: valores[5] as string,
      });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`consulta inesperada no teste: ${t.slice(0, 60)}`);
  };

  return {
    db: { query: consulta } as unknown as Queryable,
    eventos,
    faixaGravada: () => faixa,
    forcaFaixa: (outra: ScoreBand) => {
      faixa = outra;
    },
  };
}

describe("gatilho da faixa da nota (#5354)", () => {
  it("declara a entidade que o motor hidrata", () => {
    expect(ENTIDADE_ESPERADA_POR_GATILHO[GATILHO_FAIXA_MUDOU]).toBe(ENTIDADE_DO_GATILHO_DE_FAIXA);
    expect(ENTIDADE_DO_GATILHO_DE_FAIXA).toBe("crm_lead");
  });

  it("faixa igual não é acontecimento; faixa diferente carrega anterior e nova", () => {
    expect(
      eventoDeMudancaDeFaixa({
        leadId: LEAD,
        contactId: CONTATO,
        bandAnterior: "morno",
        bandNova: "morno",
        score: 55,
      }),
    ).toBeNull();

    expect(
      eventoDeMudancaDeFaixa({
        leadId: LEAD,
        contactId: CONTATO,
        bandAnterior: null,
        bandNova: "quente",
        score: 82,
      }),
    ).toEqual({
      eventType: GATILHO_FAIXA_MUDOU,
      entityKind: "crm_lead",
      entityId: LEAD,
      payload: {
        lead_id: LEAD,
        contact_id: CONTATO,
        band_anterior: null,
        band_nova: "quente",
        score: 82,
      },
    });
  });

  it("a primeira nota emite com anterior nula, a repetição não emite e a mudança emite uma vez", async () => {
    const banco = bancoComFaixa(null);

    const primeira = await recalculaScoreDoLead(banco.db, ORG, LEAD);
    expect(primeira.gravou).toBe(true);
    expect(banco.eventos).toHaveLength(1);

    const nasceu = banco.eventos[0]!;
    expect(nasceu.eventType).toBe(GATILHO_FAIXA_MUDOU);
    expect(nasceu.entityKind).toBe("crm_lead");
    expect(nasceu.entityId).toBe(LEAD);
    expect(nasceu.payload.lead_id).toBe(LEAD);
    expect(nasceu.payload.contact_id).toBe(CONTATO);
    expect(nasceu.payload.band_anterior).toBeNull();
    expect(nasceu.payload.band_nova).toBe(banco.faixaGravada());
    expect(typeof nasceu.payload.score).toBe("number");
    // A emissão carrega a organização e metadata vazia: o carimbo da origem é
    // do banco, não inventado aqui.
    expect(nasceu.organizationId).toBe(ORG);
    expect(nasceu.metadata).toEqual({});

    // Recálculo com os MESMOS sinais: a faixa lida agora é a que acabou de ser
    // gravada, então nada mudou — e nada é emitido.
    const faixaDaPrimeira = banco.faixaGravada()!;
    const repeticao = await recalculaScoreDoLead(banco.db, ORG, LEAD);
    expect(repeticao.gravou).toBe(true);
    expect(banco.eventos).toHaveLength(1);
    expect(banco.faixaGravada()).toBe(faixaDaPrimeira);

    // O cliente "andou" no funil do banco: a faixa gravada é outra. A próxima
    // gravação é uma MUDANÇA e emite exatamente um evento, com as duas faixas.
    const anteriorForcada: ScoreBand = faixaDaPrimeira === "frio" ? "quente" : "frio";
    banco.forcaFaixa(anteriorForcada);
    await recalculaScoreDoLead(banco.db, ORG, LEAD);

    expect(banco.eventos).toHaveLength(2);
    const mudou = banco.eventos[1]!;
    expect(mudou.payload.band_anterior).toBe(anteriorForcada);
    // A faixa nova é a que a fórmula decidiu para estes sinais; o que importa
    // aqui é que ela é DIFERENTE da gravada e que a anterior viajou no payload.
    expect(["frio", "morno", "quente"]).toContain(mudou.payload.band_nova);
    expect(mudou.payload.band_nova).not.toBe(mudou.payload.band_anterior);
  });
});
