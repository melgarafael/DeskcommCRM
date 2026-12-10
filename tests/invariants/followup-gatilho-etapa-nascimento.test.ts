import { afterAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { triggerConfigSchema } from "@/lib/followup/api-schemas";
import type { FollowupGateDb } from "@/lib/followup/agent-followup-gate";
import { noDeGatilhoDoGrafo } from "@/lib/followup/agent-followup-gate";
import {
  aplicaGatilhoDeEtapa,
  type GatilhoEtapaDb,
  type PointerDeEtapa,
} from "@/lib/followup/gatilho-etapa";
import type { FlowGraph } from "@/lib/followup/graph-schema";

/**
 * O NEGÓCIO QUE NASCE JÁ NA ETAPA MARCADA — issue #5501.
 *
 * O gatilho «Etapa do funil» era event-driven e só escutava
 * `lead.stage_changed`. Só que o nascimento do negócio emite `lead.created`
 * (`app/api/v1/leads/_handler.ts:1082`; `lib/leads/nascimento-do-lead.ts:881`) e
 * NUNCA `lead.stage_changed` — logo o negócio que a campanha de Prospecção cria
 * já na etapa gatilho (e o da importação, e o do webhook de entrada) nunca
 * entrava na fila. A issue mediu 20 leads parados e a Fila zerada.
 *
 * O conserto NÃO cria segundo motor: o MESMO `aplicaGatilhoDeEtapa` passa a
 * aceitar o evento de nascimento, e o `stage_id` do payload é a etapa em que o
 * negócio nasceu. Os portões continuam os mesmos (agente publicado +
 * `followup.enabled` + gate-out), e a idempotência continua sendo o índice
 * `idx_followup_enrollments_one_live` — não uma condição escrita em TS.
 *
 * A importação de planilha continua de fora, e é deliberado: 400 linhas viram
 * 400 mensagens proativas de uma vez. O irmão `gatilho-lead.ts` já tinha esse
 * corte (`metadata.via`), e o gatilho de etapa o herda — conta
 * `vindos_de_planilha`, nunca cala.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

/** Pointers deste arquivo, para o `afterAll` apagar exatamente o que criou. */
const pointersCriados: string[] = [];

afterAll(async () => {
  if (pointersCriados.length > 0) {
    await pool.query(`delete from followup_flow_pointers where id = any($1::uuid[])`, [
      pointersCriados,
    ]);
  }
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    `delete from followup_flow_pointers where trigger_config->>'kind' = 'stage_change'
       or name like 'Nascimento na Etapa %'`,
  );
});

// ---- GatilhoEtapaDb sobre pg puro (espelha o adapter de produção) --------

function gatilhoDb(): GatilhoEtapaDb {
  return {
    async carregaPointersDeEtapa(orgId) {
      const { rows } = await pool.query<{
        id: string;
        organization_id: string;
        active_version_id: string | null;
        trigger_config: unknown;
      }>(
        `select id, organization_id, active_version_id, trigger_config
           from followup_flow_pointers
          where organization_id = $1 and status = 'active' and active_version_id is not null`,
        [orgId],
      );
      const pointers: PointerDeEtapa[] = [];
      for (const row of rows) {
        if (!row.active_version_id) continue;
        const parsed = triggerConfigSchema.safeParse(row.trigger_config);
        if (!parsed.success || parsed.data.kind !== "stage_change") continue;
        pointers.push({
          id: row.id,
          organization_id: row.organization_id,
          active_version_id: row.active_version_id,
          stage_id: parsed.data.params.stage_id,
        });
      }
      return pointers;
    },
    async carregaContatoDoNegocio(orgId, leadId) {
      const { rows } = await pool.query<{ contact_id: string | null }>(
        `select contact_id from crm_leads where id = $1 and organization_id = $2`,
        [leadId, orgId],
      );
      return rows[0]?.contact_id ?? null;
    },
    async carregaNoDeGatilho(orgId, versionId) {
      const { rows } = await pool.query<{ graph: FlowGraph }>(
        `select graph from followup_flow_versions where organization_id = $1 and id = $2`,
        [orgId, versionId],
      );
      if (rows.length === 0) return null;
      return noDeGatilhoDoGrafo(rows[0]!.graph);
    },
    async insereEnrollment(input) {
      try {
        const { rows } = await pool.query<{ id: string }>(
          input.next_eval_at === undefined || input.next_eval_at === null
            ? `insert into followup_enrollments
                 (organization_id, pointer_id, version_id, contact_id, lead_id, current_node_id, status, agent_id)
               values ($1, $2, $3, $4, $5, $6, 'active', $7) returning id`
            : `insert into followup_enrollments
                 (organization_id, pointer_id, version_id, contact_id, lead_id, current_node_id, status, agent_id, next_eval_at)
               values ($1, $2, $3, $4, $5, $6, 'active', $7, $8) returning id`,
          [
            input.organization_id,
            input.pointer_id,
            input.version_id,
            input.contact_id,
            input.lead_id ?? null,
            input.current_node_id,
            input.agent_id,
            ...(input.next_eval_at === undefined || input.next_eval_at === null
              ? []
              : [input.next_eval_at]),
          ],
        );
        return { inserted: true, id: rows[0]!.id };
      } catch (err) {
        if ((err as { code?: string }).code === "23505") return { inserted: false, id: null };
        throw err;
      }
    },
    async insereEventoDoEnrollment(evento) {
      try {
        await pool.query(
          `insert into followup_enrollment_events
             (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
           values ($1, $2, $3, $4, $5, $6)`,
          [
            evento.organization_id,
            evento.enrollment_id,
            evento.node_id,
            evento.event_type,
            JSON.stringify(evento.payload),
            evento.idempotency_key,
          ],
        );
      } catch (err) {
        if ((err as { code?: string }).code !== "23505") throw err;
      }
    },
  };
}

function pgGateDb(): FollowupGateDb {
  return {
    async loadEnabledPublishedFollowupAgents(orgId) {
      const { rows } = await pool.query<{ agent_id: string; followup: unknown }>(
        `select agent_id, followup from ai_agent_versions where organization_id = $1 and status = 'published'`,
        [orgId],
      );
      const byAgent = new Map<string, Set<string>>();
      for (const row of rows) {
        const f = row.followup as { enabled?: unknown; flow_pointer_ids?: unknown } | null;
        if (!f || f.enabled !== true || !Array.isArray(f.flow_pointer_ids)) continue;
        const set = byAgent.get(row.agent_id) ?? new Set<string>();
        for (const id of f.flow_pointer_ids) if (typeof id === "string") set.add(id);
        if (set.size > 0) byAgent.set(row.agent_id, set);
      }
      return [...byAgent].map(([agentId, ids]) => ({ agentId, pointerIds: [...ids] }));
    },
  };
}

// ---- seeds ---------------------------------------------------------------

let orgSeq = 0;
function nextOrgId(): string {
  orgSeq += 1;
  return `e5501${String(orgSeq).padStart(3, "0")}-0000-4000-8000-000000000001`;
}

async function seedOrg(org: string): Promise<void> {
  const name = `nascimento-na-etapa-${org.slice(0, 8)}`;
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $4) on conflict (id) do nothing`,
    [org, name, name, name],
  );
}

async function seedContact(org: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into contacts (organization_id, display_name) values ($1, 'Contato do Nascimento') returning id`,
    [org],
  );
  return rows[0]!.id;
}

/** Funil com duas etapas e um negócio já NA etapa informada — o "nasceu lá". */
async function seedFunilComNegocioNaEtapa(
  org: string,
  contactId: string | null,
  etapaDoNegocio: "marcada" | "neutra",
): Promise<{ etapaMarcada: string; etapaNeutra: string; leadId: string }> {
  const marca = `${Date.now()}${Math.floor(Math.random() * 10_000)}`;
  const { rows: pipe } = await pool.query<{ id: string }>(
    `insert into crm_pipelines (organization_id, name, slug) values ($1, 'Funil', $2) returning id`,
    [org, `funil-${marca}`.slice(0, 40)],
  );
  const pipelineId = pipe[0]!.id;
  const { rows: marcada } = await pool.query<{ id: string }>(
    `insert into crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Abordado', $3, 1000) returning id`,
    [org, pipelineId, `abordado-${marca}`.slice(0, 40)],
  );
  const { rows: neutra } = await pool.query<{ id: string }>(
    `insert into crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Em conversa', $3, 2000) returning id`,
    [org, pipelineId, `conversa-${marca}`.slice(0, 40)],
  );
  const etapaDoCard = etapaDoNegocio === "marcada" ? marcada[0]!.id : neutra[0]!.id;
  const { rows: lead } = await pool.query<{ id: string }>(
    `insert into crm_leads (organization_id, pipeline_id, stage_id, contact_id, title) values ($1, $2, $3, $4, 'Negócio') returning id`,
    [org, pipelineId, etapaDoCard, contactId],
  );
  return { etapaMarcada: marcada[0]!.id, etapaNeutra: neutra[0]!.id, leadId: lead[0]!.id };
}

async function seedFluxo(
  org: string,
  trigger: Record<string, unknown>,
  opts?: { comIa?: boolean },
): Promise<{ pointerId: string; versionId: string }> {
  const graph = {
    nodes: [
      { id: "t1", type: "trigger", label: "Start", position: { x: 0, y: 0 }, config: {} },
      ...(opts?.comIa
        ? [
            {
              id: "c1",
              type: "ai_classify" as const,
              label: "Class",
              position: { x: 0, y: 0 },
              config: {},
            },
          ]
        : []),
      {
        id: "e1",
        type: "end",
        label: "Done",
        position: { x: 0, y: 0 },
        config: { outcome: "converted" },
      },
    ],
    edges: [
      { id: "t1-e1", source: "t1", target: "e1", priority: 0, condition: { type: "always" } },
    ],
  } as FlowGraph;
  const { rows: version } = await pool.query<{ id: string }>(
    `insert into followup_flow_versions (organization_id, graph) values ($1, $2) returning id`,
    [org, JSON.stringify(graph)],
  );
  const { rows: pointer } = await pool.query<{ id: string }>(
    `insert into followup_flow_pointers (organization_id, name, status, active_version_id, trigger_config)
     values ($1, $2, 'active', $3, $4) returning id`,
    [
      org,
      `Nascimento na Etapa ${Date.now()}-${Math.random()}`,
      version[0]!.id,
      JSON.stringify(trigger),
    ],
  );
  pointersCriados.push(pointer[0]!.id);
  return { pointerId: pointer[0]!.id, versionId: version[0]!.id };
}

async function seedAgentePublicado(
  org: string,
  opts: { status?: string; enabled?: boolean; pointerIds?: string[] },
): Promise<string> {
  const { rows: sess } = await pool.query<{ id: string }>(
    `insert into channel_sessions (organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, 'WORKING', '\\x00'::bytea) returning id`,
    [org, `nascimento-etapa-${Date.now()}-${Math.random()}`],
  );
  const { rows: agent } = await pool.query<{ id: string }>(
    `insert into ai_agents (organization_id, name, system_prompt) values ($1, $2, 'prompt') returning id`,
    [org, `Agente do Nascimento ${Date.now()}-${Math.random()}`],
  );
  const followup = { enabled: opts.enabled ?? true, flow_pointer_ids: opts.pointerIds ?? [] };
  await pool.query(
    `insert into ai_agent_versions
       (organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, followup)
     values ($1, $2, 1, 'prompt', 'anthropic', 'claude-sonnet-4-6', $3, $4, $5)`,
    [org, agent[0]!.id, sess[0]!.id, opts.status ?? "published", JSON.stringify(followup)],
  );
  return agent[0]!.id;
}

let eventSeq = 0;
/** O literal que o nascimento grava no `event_log` — pinado aqui, não importado. */
const EVENTO_DE_NASCIMENTO = "lead.created";
/** A linha que o nascimento grava: `lead.created`, `crm_lead`, `stage_id` no payload. */
function eventoDeNascimento(
  org: string,
  leadId: string,
  stageId: string,
  opts?: { entityKind?: string; metadata?: Record<string, unknown> },
): EventRow {
  eventSeq += 1;
  return {
    id: `e5501e00-0000-4000-8000-${String(eventSeq).padStart(12, "0")}`,
    organization_id: org,
    event_type: EVENTO_DE_NASCIMENTO,
    entity_kind: opts?.entityKind ?? "crm_lead",
    entity_id: leadId,
    payload: { stage_id: stageId, pipeline_id: null },
    metadata: opts?.metadata ?? {},
    consumed_by: [],
    attempts: 0,
  };
}

const CLOCK = () => new Date();
const deps = () => ({ db: gatilhoDb(), gateDb: pgGateDb(), clock: CLOCK });

// ---- 1. nasce na etapa marcada → 1 enrollment ----------------------------

describe("gatilho de etapa — negócio que NASCE na etapa marcada (#5501)", () => {
  it("entra na fila com 1 enrollment no nó trigger; reprocessar o mesmo evento não duplica", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });
    const agentId = await seedAgentePublicado(org, { pointerIds: [pointerId] });

    const row = eventoDeNascimento(org, leadId, etapaMarcada);
    const s1 = await aplicaGatilhoDeEtapa(deps(), row);
    expect(s1.matched).toBe(true);
    expect(s1.pointers_armados).toBe(1);
    expect(s1.enrolled).toBe(1);

    const { rows } = await pool.query<{
      current_node_id: string;
      status: string;
      agent_id: string | null;
      lead_id: string | null;
    }>(
      `select current_node_id, status, agent_id, lead_id from followup_enrollments
        where pointer_id = $1 and contact_id = $2`,
      [pointerId, contactId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.current_node_id).toBe("t1");
    expect(rows[0]!.status).toBe("active");
    expect(rows[0]!.agent_id).toBe(agentId);
    expect(rows[0]!.lead_id).toBe(leadId);

    // A prova de QUEM barra a segunda vez: o índice parcial existe no schema.
    const { rows: indice } = await pool.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where indexname = 'idx_followup_enrollments_one_live'`,
    );
    expect(indice).toHaveLength(1);
    expect(indice[0]!.indexdef).toContain("UNIQUE");

    const s2 = await aplicaGatilhoDeEtapa(deps(), row);
    expect(s2.enrolled).toBe(0);
    expect(s2.skipped_existing).toBe(1);
    const { rows: depois } = await pool.query<{ n: string }>(
      `select count(*) as n from followup_enrollments where pointer_id = $1 and contact_id = $2`,
      [pointerId, contactId],
    );
    expect(Number(depois[0]!.n)).toBe(1);
  });

  it("grava a proveniência na timeline — o negócio que nasceu, a etapa, e nenhuma origem", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });
    await seedAgentePublicado(org, { pointerIds: [pointerId] });

    await aplicaGatilhoDeEtapa(deps(), eventoDeNascimento(org, leadId, etapaMarcada));

    const { rows } = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      `select e.event_type, e.payload
         from followup_enrollment_events e
         join followup_enrollments en on en.id = e.enrollment_id
        where en.pointer_id = $1 and en.contact_id = $2`,
      [pointerId, contactId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event_type).toBe("enrolled_by_stage_change");
    expect(rows[0]!.payload.lead_id).toBe(leadId);
    expect(rows[0]!.payload.from_stage_id).toBeNull();
    expect(rows[0]!.payload.to_stage_id).toBe(etapaMarcada);
  });
});

// ---- 2. nasce em etapa NÃO marcada → ninguém -----------------------------

describe("gatilho de etapa — nascimento em etapa NÃO marcada não inscreve", () => {
  it("nenhum enrollment, nenhum pointer armado", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, etapaNeutra, leadId } = await seedFunilComNegocioNaEtapa(
      org,
      contactId,
      "neutra",
    );
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });
    await seedAgentePublicado(org, { pointerIds: [pointerId] });

    const s = await aplicaGatilhoDeEtapa(deps(), eventoDeNascimento(org, leadId, etapaNeutra));
    expect(s.pointers_armados).toBe(0);
    expect(s.enrolled).toBe(0);

    const { rows } = await pool.query<{ n: string }>(
      `select count(*) as n from followup_enrollments where pointer_id = $1`,
      [pointerId],
    );
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("linha de nascimento com entity_kind legado ('lead') não arma — o motor de automação já filtra por crm_lead", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });
    await seedAgentePublicado(org, { pointerIds: [pointerId] });

    const s = await aplicaGatilhoDeEtapa(
      deps(),
      eventoDeNascimento(org, leadId, etapaMarcada, { entityKind: "lead" }),
    );
    expect(s.matched).toBe(false);
    expect(s.enrolled).toBe(0);
  });

  it("importação de planilha não inscreve — e o descarte é contado", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });
    await seedAgentePublicado(org, { pointerIds: [pointerId] });

    const s = await aplicaGatilhoDeEtapa(
      deps(),
      eventoDeNascimento(org, leadId, etapaMarcada, { metadata: { via: "importacao_planilha" } }),
    );
    expect(s.enrolled).toBe(0);
    expect(s.vindos_de_planilha).toBe(1);
  });
});

// ---- 3. os portões que já existiam valem para o nascimento ---------------

describe("gatilho de etapa — o nascimento passa pelos MESMOS portões do movimento", () => {
  it("grafo de IA com agente em RASCUNHO não libera", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(
      org,
      { kind: "stage_change", params: { stage_id: etapaMarcada } },
      { comIa: true },
    );
    await seedAgentePublicado(org, { status: "draft", pointerIds: [pointerId] });

    const s = await aplicaGatilhoDeEtapa(deps(), eventoDeNascimento(org, leadId, etapaMarcada));
    expect(s.pointers_barrados_pelo_gate).toBe(1);
    expect(s.enrolled).toBe(0);
  });

  it("grafo só de texto (sem IA) enrolla com agent_id nulo", async () => {
    const org = nextOrgId();
    await seedOrg(org);
    const contactId = await seedContact(org);
    const { etapaMarcada, leadId } = await seedFunilComNegocioNaEtapa(org, contactId, "marcada");
    const { pointerId } = await seedFluxo(org, {
      kind: "stage_change",
      params: { stage_id: etapaMarcada },
    });

    const s = await aplicaGatilhoDeEtapa(deps(), eventoDeNascimento(org, leadId, etapaMarcada));
    expect(s.enrolled).toBe(1);
    expect(s.pointers_barrados_pelo_gate).toBe(0);
  });
});
