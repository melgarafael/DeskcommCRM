// @vitest-environment node
//
// A MENSALIDADE ACOMPANHA O NEGÓCIO NA TROCA DE FUNIL
//
// A automação (gatilho de contato) e o roteador de intenção leem a origem com
// `COLUNAS_DA_ORIGEM`, e a lista não trazia o recorrente. O clone usa
// `origem.recurring_* ?? null`, então a coluna não lida virava `null` sem erro:
// o negócio novo nascia sem a mensalidade e o antigo era encerrado.
//
// Os dois primeiros casos rodam o caminho real até a gravação. O dublê APLICA a
// projeção do `select()`, e é isso que os faz medir a lista de colunas.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: async () => ({ data: null, error: null }) }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { aplicaDestinoDaIntencao } from "@/lib/agent-engine/agent/destino-da-intencao";
import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/create-or-move-lead";
import type { ActionCtx } from "@/lib/automation/types";
import { montaPayloadDoClone, type OrigemParaClonar } from "@/lib/leads/clonar-para-funil";
import { COLUNAS_DA_ORIGEM } from "@/lib/leads/transfere-para-o-funil";
import { ORG_ID, PIPE, etapa, funilRow, makeDb } from "@/tests/helpers/stages-db-double";

const FUNIL_DESTINO = "66666666-4444-4444-8866-666666666666";
const CONTATO = "contato-1";
const ORIGEM = "lead-com-mensalidade";

const MENSALIDADE = {
  recurring_value_cents: 50000,
  recurring_period: "monthly",
  recurring_months: 12,
};

function banco() {
  return makeDb({
    contacts: [{ id: CONTATO, organization_id: ORG_ID, is_blocked: false, is_anonymized: false }],
    pipelines: [
      funilRow({ id: PIPE, name: "Entrada" }),
      funilRow({ id: FUNIL_DESTINO, name: "Contratos" }),
    ],
    stages: [
      etapa({ id: "entrada", name: "Entrada" }),
      etapa({ id: "perdido", name: "Perdido", position: 9000, is_lost: true }),
      etapa({ id: "destino", name: "Novo", pipeline_id: FUNIL_DESTINO }),
    ],
    leads: [
      {
        id: ORIGEM,
        pipeline_id: PIPE,
        stage_id: "entrada",
        organization_id: ORG_ID,
        contact_id: CONTATO,
        status: "open",
        title: "Implantação + mensalidade",
        value_cents: 200000,
        ...MENSALIDADE,
        currency: "BRL",
        tags: [],
        custom_fields: {},
        source: "manual",
        source_metadata: {},
        created_at: "2026-12-01T00:00:00Z",
        last_activity_at: "2026-12-02T00:00:00Z",
      },
    ] as never,
  });
}

function negocioNovo(db: ReturnType<typeof banco>) {
  return db.tabelas.crm_leads.find((l) => l.pipeline_id === FUNIL_DESTINO);
}

describe("trocar de funil leva a mensalidade do negócio", () => {
  it("pela automação, num gatilho de contato", async () => {
    const db = banco();
    const resultado = await getAction("create_or_move_lead")!.execute(
      {
        admin: db.client as unknown as ActionCtx["admin"],
        organizationId: ORG_ID,
        ruleId: "regra-1",
        ruleName: "Etiqueta → Contratos",
        event: {
          id: "ev-1",
          organization_id: ORG_ID,
          event_type: "contact.tag_added",
          entity_kind: "contact",
          entity_id: CONTATO,
          payload: {},
          metadata: {},
        } as unknown as ActionCtx["event"],
        context: { contact: { id: CONTATO, name: "Cliente" } },
        requestId: "req-1",
      },
      { pipeline_id: FUNIL_DESTINO, stage_id: "destino" },
    );

    expect(resultado).toMatchObject({ status: "success", detail: { origem: ORIGEM } });
    expect(negocioNovo(db)).toMatchObject({ value_cents: 200000, ...MENSALIDADE });
  });

  it("pelo roteador de intenção", async () => {
    const db = banco();
    const resultado = await aplicaDestinoDaIntencao({
      admin: db.client as never,
      organizationId: ORG_ID,
      contactId: CONTATO,
      destinoPipelineId: FUNIL_DESTINO,
      destinoStageId: "destino",
      handlerCtx: {
        organization_id: ORG_ID,
        actor: { type: "ai_agent", id: "job-1", role: "ai_operator", agent_id: "agente-1" },
        requestId: "job-1",
      },
    });

    expect(resultado).toMatchObject({ status: "transferido", origemId: ORIGEM });
    expect(negocioNovo(db)).toMatchObject({ value_cents: 200000, ...MENSALIDADE });
  });

  // A próxima coluna esquecida acusa aqui, com o nome dela.
  it("toda coluna que a cópia usa está na lista que a origem lê", () => {
    const usadas = new Set<string>();
    const espia = new Proxy({} as OrigemParaClonar, {
      get(_alvo, chave) {
        if (typeof chave === "string") usadas.add(chave);
        return undefined;
      },
    });
    montaPayloadDoClone(espia, {
      id: "destino",
      pipeline_id: FUNIL_DESTINO,
      position: 1,
      is_won: false,
      is_lost: false,
      is_archived: false,
    });

    const lidas = new Set(COLUNAS_DA_ORIGEM.split(",").map((coluna) => coluna.trim()));
    expect(usadas.size).toBeGreaterThan(0);
    expect([...usadas].filter((coluna) => !lidas.has(coluna))).toEqual([]);
  });
});
