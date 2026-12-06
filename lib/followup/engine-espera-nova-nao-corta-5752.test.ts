/**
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
 * O `wait` só pode aceitar um wake DEPOIS de estacionar (`waitElapsed`), que é
 * o que a chave `${nó}:${passos}` do `wait_started` prova. Um wake escrito
 * antes de o nó existir não é resposta a esta espera: é a mensagem que a
 * classificação ainda estava aplicando.
 */
import { describe, expect, it, vi } from "vitest";

import { avancarEnrollmentAtivo, type AdminClient, type TickDeps } from "./engine";
import type { EnrollmentEventRef, EnrollmentRow } from "./node-handlers";
import type { FlowGraph } from "./graph-schema";

const AGORA = new Date("2026-12-03T17:01:37.000Z");
const DOIS_DIAS_MS = 2 * 24 * 60 * 60 * 1000;
const CLASSIFICADO_EM = "2026-12-03T17:01:19.000Z";

const GRAFO = {
  nodes: [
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

function inscricao(passos: number): EnrollmentRow {
  return {
    id: "enr-5752",
    organization_id: "org-1",
    pointer_id: "ptr-1",
    version_id: "ver-1",
    contact_id: "contact-1",
    conversation_id: null,
    current_node_id: "lento-etapa-1",
    status: "active",
    // A classificação gravou `now`; é o que faz o tick chegar aqui na hora.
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
    updated_at: CLASSIFICADO_EM,
  };
}

function dublê(eventos: EnrollmentEventRef[]) {
  const passos: Array<Record<string, unknown>> = [];
  const gravados: Array<{ event_type: string; idempotency_key: string }> = [];
  const chaves = new Set(eventos.map((e) => e.idempotency_key).filter((k): k is string => !!k));

  const db = {
    loadFlowGraph: vi.fn(async () => GRAFO),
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
    // Só o marcador da reatividade: nenhum `wait_started` em `lento-etapa-1`
    // neste passo — o nó nunca estacionou (a chave `lento-etapa-1:3` não existe).
    const eventos: EnrollmentEventRef[] = [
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
