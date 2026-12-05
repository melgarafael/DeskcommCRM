/**
 * Produção (#5659): o lead respondeu ao follow-up com áudio (ou foto,
 * figurinha). A mídia acorda a espera (`inbound_woke`), mas
 * `loadLastInboundBody` lê só `body` — que vem vazio. O `match_reply` sem
 * `save_to` caía no fim do case e avançava por `no_reply`: quem respondeu por
 * mídia era tratado como silêncio e levava o toque de "não respondeu".
 *
 * Mídia é resposta: sem `save_to`, sai pelo ALWAYS, como um texto que não casa
 * ramo nenhum. Nó de captação segue esperando texto, e o ramo `!waitElapsed`
 * (o "." que enfileirou o menu) continua devolvendo `wait`.
 */
import { describe, expect, it, vi } from "vitest";

import { avancarEnrollmentAtivo, type AdminClient, type TickDeps } from "./engine";
import type { EnrollmentEventRef, EnrollmentRow } from "./node-handlers";
import type { FlowGraph } from "./graph-schema";

const NOW = new Date("2026-09-20T17:03:00.000Z");
const PARK = "2026-09-20T16:48:00.000Z";
const WAKE_AT = "2026-09-20T17:02:48.380Z";

function grafo(configExtra: Record<string, unknown> = {}, semAlways = false): FlowGraph {
  const g = {
    nodes: [
      {
        id: "match_reply-1",
        type: "match_reply",
        config: {
          branches: [{ id: "br_sim", op: "eq", label: "1", pattern: "1" }],
          grace_timeout_ms: 7_200_000,
          ...configExtra,
        },
      },
      { id: "action-sim", type: "action", config: { mode: "text", body: "agendar" } },
      { id: "action-sempre", type: "action", config: { mode: "text", body: "segue" } },
      { id: "action-sem-resposta", type: "action", config: { mode: "text", body: "insiste" } },
    ],
    edges: [
      { id: "e-sim", source: "match_reply-1", target: "action-sim", priority: 0, condition: { type: "branch", branch_id: "br_sim" } },
      { id: "e-sempre", source: "match_reply-1", target: "action-sempre", priority: 0, condition: { type: "always" } },
      { id: "e-sem-resposta", source: "match_reply-1", target: "action-sem-resposta", priority: 0, condition: { type: "branch", branch_id: "no_reply" } },
    ],
  };
  if (semAlways) g.edges = g.edges.filter((e) => e.condition.type !== "always");
  return g as unknown as FlowGraph;
}

function enrollment(): EnrollmentRow {
  return {
    id: "enr-1",
    organization_id: "org-1",
    pointer_id: "ptr-1",
    version_id: "ver-1",
    contact_id: "contact-1",
    conversation_id: null,
    current_node_id: "match_reply-1",
    status: "active",
    next_eval_at: WAKE_AT,
    claimed_until: null,
    attempts: 0,
    max_attempts: 5,
    last_error: null,
    steps_taken: 3,
    outcome: null,
    cancel_reason: null,
    started_at: PARK,
    completed_at: null,
    updated_at: NOW.toISOString(),
  };
}

function cenario(opts: {
  corpo: string | null;
  comInbound: boolean;
  salvaDestino?: boolean;
  semAlways?: boolean;
}): Promise<Array<Record<string, unknown>>> {
  const eventos: EnrollmentEventRef[] = [
    {
      node_id: "match_reply-1",
      // chave do passo ANTERIOR: é o que faz `waitElapsed` ser true com steps 3.
      idempotency_key: "match_reply-1:2",
      event_type: "wait_started",
      payload: { wake_status: "waiting_reply", next_eval_at: "2026-09-20T19:02:48.380Z" },
    },
  ];
  if (opts.comInbound) {
    eventos.push({
      node_id: "match_reply-1",
      idempotency_key: "match_reply-1:3:wake",
      event_type: "inbound_woke",
      payload: {},
    });
  }

  const passos: Array<Record<string, unknown>> = [];
  const chaves = new Set(eventos.map((e) => e.idempotency_key).filter((k): k is string => !!k));
  const db = {
    loadFlowGraph: vi.fn(async () => grafo(opts.salvaDestino ? { save_to: { kind: "contact_name" } } : {}, opts.semAlways)),
    loadLeadFacts: vi.fn(async () => ({ lead_stage: null, tags: [], contact_name: null, custom_fields: {} })),
    loadEnrollmentEvents: vi.fn(async () => eventos),
    loadLastInboundBody: vi.fn(async () => opts.corpo),
    loadFlowPointerName: vi.fn(async () => null),
    insertEnrollmentEvent: vi.fn(async (event: { idempotency_key: string }) => {
      if (chaves.has(event.idempotency_key)) return { inserted: false };
      chaves.add(event.idempotency_key);
      return { inserted: true };
    }),
    updateEnrollment: vi.fn(async (_id: string, _org: string, patch: Record<string, unknown>) => {
      passos.push(patch);
    }),
  } as unknown as AdminClient;

  const deps: TickDeps = { db, clock: () => NOW, enqueueJob: async () => {} };
  return avancarEnrollmentAtivo(deps, enrollment()).then(() => passos);
}

describe("match_reply — mídia do lead conta como resposta (#5659)", () => {
  it("mídia com a espera vencida, sem save_to, avança pelo ALWAYS e não pelo no_reply", async () => {
    const passos = await cenario({ corpo: null, comInbound: true });

    expect(passos.some((p) => p.current_node_id === "action-sempre")).toBe(true);
    expect(passos.some((p) => p.current_node_id === "action-sem-resposta")).toBe(false);
  });

  it("mídia com a espera vencida e save_to continua esperando texto", async () => {
    const passos = await cenario({ corpo: null, comInbound: true, salvaDestino: true });

    expect(passos.some((p) => p.status === "waiting_reply")).toBe(true);
    expect(passos.some((p) => p.current_node_id === "action-sempre")).toBe(false);
    expect(passos.some((p) => p.current_node_id === "action-sem-resposta")).toBe(false);
  });

  it("controle: texto que casa o ramo continua saindo pelo ramo", async () => {
    const passos = await cenario({ corpo: "1", comInbound: true });

    expect(passos.some((p) => p.current_node_id === "action-sim")).toBe(true);
    expect(passos.some((p) => p.current_node_id === "action-sempre")).toBe(false);
    expect(passos.some((p) => p.current_node_id === "action-sem-resposta")).toBe(false);
  });

  it("mídia num nó sem aresta always segue o mesmo destino do texto que não casa (1º ramo), sem fail nem no_reply", async () => {
    const midia = await cenario({ corpo: null, comInbound: true, semAlways: true });
    const texto = await cenario({ corpo: "talvez", comInbound: true, semAlways: true });

    expect(texto.some((p) => p.current_node_id === "action-sim")).toBe(true);
    expect(midia.some((p) => p.current_node_id === "action-sim")).toBe(true);
    expect(midia.some((p) => p.current_node_id === "action-sem-resposta")).toBe(false);
    expect(midia.some((p) => p.last_error !== undefined && p.last_error !== null)).toBe(false);
  });

  it("controle: espera vencida sem inbound nenhum continua caindo no no_reply", async () => {
    const passos = await cenario({ corpo: null, comInbound: false });

    expect(passos.some((p) => p.current_node_id === "action-sem-resposta")).toBe(true);
    expect(passos.some((p) => p.current_node_id === "action-sempre")).toBe(false);
  });
});
