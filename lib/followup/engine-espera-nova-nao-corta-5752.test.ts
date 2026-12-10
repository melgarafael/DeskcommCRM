/**
 * A PRIMEIRA PASSADA do `wait` — os dois casos que chegam antes de a espera
 * estacionar (#5752 × #5759).
 *
 * #5752 — o 2º inbound que chega ENTRE a classificação e o 1º tick do `wait`
 * cortava a espera NOVA, e o lead recebia duas mensagens em menos de 1 min.
 *
 * Produção (03/12, inscrição `51d68e5b`, fluxo "Retomar contato"):
 *
 *   17:01:19 ai_classified      → a classificação avança a inscrição para
 *                                 `lento-etapa-1` com `status: active` e
 *                                 `next_eval_at = now` (turn-bridge).
 *   17:01:37 inbound_woke       → 2º inbound: a reatividade vê `active`, o
 *                                 guarda de pergunta passa (a mensagem é
 *                                 posterior ao `updated_at` gravado pela
 *                                 classificação) e escreve o marcador com a
 *                                 chave `lento-etapa-1:<passos>:wake`.
 *   17:01:38 node_advanced      → 1º tick do `wait`: `wokeEarly` é verdadeiro e
 *                                 o nó seguia sem nunca estacionar — a espera
 *                                 de DIAS passou em 0 s, e o envio seguinte
 *                                 saiu 45 s depois do anterior.
 *
 * #5759 — a MESMA janela existe depois de um ENVIO, e aí o wake é resposta de
 * verdade. `action_sent` também põe o nó seguinte com `next_eval_at = now`
 * (`turn-bridge.ts`); se o envio saiu pelo dreno do cron ou pelo turno do
 * agent-worker, o `wait` ainda não foi avaliado quando o lead responde à
 * mensagem que acabou de receber. A resposta grava o wake no passo corrente e
 * o 1º tick do `wait` chega com `waitElapsed` falso — com a regra crua
 * `wokeEarly && waitElapsed` a espera estacionava pela duração inteira e a
 * resposta era engolida.
 *
 * O sinal que separa os dois é o EVENTO DO PASSO ANTERIOR, que já está na
 * trilha da inscrição: `ai_classified` (a classificação avançou para cá) ⇒ a
 * mensagem é continuação do que acabou de ser classificado e NÃO corta;
 * `action_sent` (houve um envio antes da espera) ⇒ é resposta ao envio e corta.
 */
import { describe, expect, it, vi } from "vitest";

import { avancarEnrollmentAtivo, type AdminClient, type TickDeps } from "./engine";
import type { EnrollmentEventRef, EnrollmentRow } from "./node-handlers";
import type { FlowGraph } from "./graph-schema";

const AGORA = new Date("2026-12-03T17:01:37.000Z");
const DOIS_DIAS_MS = 2 * 24 * 60 * 60 * 1000;
const UM_DIA_MS = 24 * 60 * 60 * 1000;
const CLASSIFICADO_EM = "2026-12-03T17:01:19.000Z";
const ENVIADO_EM = "2026-12-03T16:59:00.000Z";

/** #5752: `classificar` (ai_classify) → `lento-etapa-1` (wait) → envio. */
const GRAFO = {
  nodes: [
    { id: "classificar", type: "ai_classify", config: { branches: [], grace_timeout_ms: 0 } },
    {
      id: "lento-etapa-1",
      type: "wait",
      config: { mode: "fixed", duration_ms: DOIS_DIAS_MS },
    },
    { id: "lento-msg-1", type: "action", config: { mode: "text", body: "Oi! Passando para saber..." } },
  ],
  edges: [
    {
      id: "e-espera-sempre",
      source: "lento-etapa-1",
      target: "lento-msg-1",
      priority: 0,
      condition: { type: "always" },
    },
  ],
} as unknown as FlowGraph;

/** #5759 (repro do mantenedor): `msg-1` (action) → `espera` (wait 1 dia) → `msg-2`. */
const GRAFO_ENVIO = {
  nodes: [
    { id: "msg-1", type: "action", config: { mode: "text", body: "Oi! Tudo bem?" } },
    { id: "espera", type: "wait", config: { mode: "fixed", duration_ms: UM_DIA_MS } },
    { id: "msg-2", type: "action", config: { mode: "text", body: "Voltando aqui..." } },
  ],
  edges: [
    { id: "e-msg1-espera", source: "msg-1", target: "espera", priority: 0, condition: { type: "always" } },
    { id: "e-espera-msg2", source: "espera", target: "msg-2", priority: 0, condition: { type: "always" } },
  ],
} as unknown as FlowGraph;

function inscricao(passos: number, nodeId = "lento-etapa-1", atualizadoEm = CLASSIFICADO_EM): EnrollmentRow {
  return {
    id: "enr-5752",
    organization_id: "org-1",
    pointer_id: "ptr-1",
    version_id: "ver-1",
    contact_id: "contact-1",
    conversation_id: null,
    current_node_id: nodeId,
    status: "active",
    // A classificação (ou o `action_sent`) gravou `now`; é o que faz o tick
    // chegar aqui na hora, antes de o `wait` ter estacionado.
    next_eval_at: AGORA.toISOString(),
    claimed_until: null,
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    steps_taken: passos,
    outcome: null,
    cancel_reason: null,
    started_at: CLASSIFICADO_EM,
    completed_at: null,
    updated_at: atualizadoEm,
  };
}

function dublê(eventos: EnrollmentEventRef[], grafo: FlowGraph = GRAFO) {
  const passos: Array<Record<string, unknown>> = [];
  const gravados: Array<{ event_type: string; idempotency_key: string }> = [];
  const chaves = new Set(eventos.map((e) => e.idempotency_key).filter((k): k is string => !!k));

  const db = {
    loadFlowGraph: vi.fn(async () => grafo),
    loadLeadFacts: vi.fn(async () => ({ lead_stage: null, tags: [] })),
    loadEnrollmentEvents: vi.fn(async () => eventos),
    loadFlowPointerName: vi.fn(async () => null),
    insertEnrollmentEvent: vi.fn(
      async (event: { event_type: string; idempotency_key: string }) => {
        gravados.push({ event_type: event.event_type, idempotency_key: event.idempotency_key });
        if (chaves.has(event.idempotency_key)) return { inserted: false };
        chaves.add(event.idempotency_key);
        return { inserted: true };
      },
    ),
    updateEnrollment: vi.fn(async (_id: string, _org: string, patch: Record<string, unknown>) => {
      passos.push(patch);
    }),
  } as unknown as AdminClient;

  const deps: TickDeps = { db, clock: () => AGORA, enqueueJob: async () => {} };
  return { deps, passos, gravados };
}

describe("#5752 — wake chegou antes de a espera estacionar", () => {
  it("o 2º inbound da classificação NÃO corta a espera nova: o nó estaciona com a duração configurada", async () => {
    // A trilha real: a classificação gravou `ai_classified` na chave do passo
    // anterior (`classificar:3`) e avançou para `lento-etapa-1` (passos=4); o
    // 2º inbound da mesma rajada gravou o wake antes de o nó estacionar —
    // nenhum `wait_started` em `lento-etapa-1` existe ainda.
    const eventos: EnrollmentEventRef[] = [
      {
        node_id: "classificar",
        idempotency_key: "classificar:3",
        event_type: "ai_classified",
        payload: { class: "interessado" },
      },
      {
        node_id: "lento-etapa-1",
        idempotency_key: "lento-etapa-1:4:wake",
        event_type: "inbound_woke",
        payload: {},
      },
    ];
    const { deps, passos, gravados } = dublê(eventos);

    await avancarEnrollmentAtivo(deps, inscricao(4));

    const ultimo = passos.at(-1)!;
    expect(
      passos.some((p) => p.current_node_id === "lento-msg-1"),
      "o wake anterior ao estacionamento não pode avançar o fluxo (#5752): sairia a 2ª mensagem",
    ).toBe(false);
    expect(ultimo.current_node_id, "o nó da espera continua o mesmo").toBe("lento-etapa-1");
    expect(ultimo.next_eval_at, "a espera vale a duração do nó, não `agora`").toBe(
      new Date(AGORA.getTime() + DOIS_DIAS_MS).toISOString(),
    );
    expect(
      gravados.map((g) => g.event_type),
      "o passo tem de ser o `wait_started` do estacionamento, não um `node_advanced`",
    ).toContain("wait_started");
  });

  it("a resposta depois da espera estacionada continua cortando o timer", async () => {
    // Espera JÁ estacionada: `wait_started` em `lento-etapa-1:4` (passos sobe
    // para 5) e o wake da resposta no passo 5 — o caminho que a issue manda
    // preservar.
    const eventos: EnrollmentEventRef[] = [
      {
        node_id: "lento-etapa-1",
        idempotency_key: "lento-etapa-1:4",
        event_type: "wait_started",
        payload: { next_eval_at: "2026-12-05T17:01:38.000Z" },
      },
      {
        node_id: "lento-etapa-1",
        idempotency_key: "lento-etapa-1:5:wake",
        event_type: "inbound_woke",
        payload: {},
      },
    ];
    const { deps, passos } = dublê(eventos);

    await avancarEnrollmentAtivo(deps, inscricao(5));

    expect(
      passos.at(-1)?.current_node_id,
      "resposta com a espera estacionada avança na hora",
    ).toBe("lento-msg-1");
  });
});

describe("#5759 — a resposta ao envio que veio antes da espera continua cortando", () => {
  it("action → wait: o wake antes do 1º tick segue para `msg-2` na hora, sem esperar 1 dia", async () => {
    // Repro do mantenedor: grafo `msg-1 (action) → espera (wait fixed, 1 dia) →
    // msg-2`, inscrição em `espera` com passos=4 e os eventos
    // `action_sent msg-1:3` + `inbound_woke espera:4:wake`. A resposta chegou
    // DEPOIS do envio, então ela corta a espera — o timer é teto, não atraso.
    const eventos: EnrollmentEventRef[] = [
      { node_id: "msg-1", idempotency_key: "msg-1:3", event_type: "action_sent", payload: {} },
      { node_id: "espera", idempotency_key: "espera:4:wake", event_type: "inbound_woke", payload: {} },
    ];
    const { deps, passos, gravados } = dublê(eventos, GRAFO_ENVIO);

    await avancarEnrollmentAtivo(deps, inscricao(4, "espera", ENVIADO_EM));

    const ultimo = passos.at(-1)!;
    expect(
      ultimo.current_node_id,
      "a resposta ao envio tem de seguir para msg-2 na hora (#5759)",
    ).toBe("msg-2");
    expect(ultimo.next_eval_at, "segue agora, não daqui a 1 dia").toBe(AGORA.toISOString());
    expect(
      gravados.map((g) => g.event_type),
      "o passo tem de ser o `node_advanced`, não o `wait_started` que engole a resposta",
    ).toContain("node_advanced");
  });

  it("trilha sem o evento do passo anterior: comportamento declarado — vale o de antes da #5752 (corta)", async () => {
    // Sem o evento que fechou o passo anterior não há prova de que o wake é
    // continuação da classificação. A escolha é falhar para o lado do produto
    // antigo: o wake corta a espera (nunca segurar a resposta de um lead por
    // dias por causa de uma trilha incompleta). A #5752 sempre traz o
    // `ai_classified` que avançou para cá, então o caso dela não depende disto.
    const eventos: EnrollmentEventRef[] = [
      { node_id: "espera", idempotency_key: "espera:4:wake", event_type: "inbound_woke", payload: {} },
    ];
    const { deps, passos } = dublê(eventos, GRAFO_ENVIO);

    await avancarEnrollmentAtivo(deps, inscricao(4, "espera", ENVIADO_EM));

    expect(passos.at(-1)?.current_node_id).toBe("msg-2");
  });
});
