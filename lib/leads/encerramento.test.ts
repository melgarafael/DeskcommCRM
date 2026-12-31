import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HandlerCtx } from "@/lib/api/handlers/types";
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));
// O financeiro do fecho (#3602, fatia 5): o cerco (`recorrencia-do-fecho`) roda
// de verdade, e o que se observa são as duas funções do molde.
const molde = vi.hoisted(() => ({
  recorrenciaDoNegocio: vi.fn(async () => ({ estado: "criado" })),
  desativaRecorrenciaDoNegocio: vi.fn(async () => ({ estado: "desativado" })),
}));
vi.mock("@/lib/financeiro/recorrencia-do-negocio", () => molde);
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));

import { encerraDemanda } from "./encerramento";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PIPELINE = "33333333-3333-4333-8333-333333333333";
const LEAD = "44444444-4444-4444-8444-444444444444";
const OPEN_STAGE = "55555555-5555-4555-8555-555555555555";
const WON_STAGE = "66666666-6666-4666-8666-666666666666";
const LOST_STAGE = "77777777-7777-4777-8777-777777777777";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "88888888-8888-4888-8888-888888888888" },
  requestId: "99999999-9999-4999-8999-999999999999",
};

type Row = Record<string, unknown>;

function makeDb({
  leads = [],
  stages = [],
  pipelines = [],
  reactivations = [],
  updateError,
}: {
  leads?: Row[];
  stages?: Row[];
  /** Linhas de `crm_pipelines` — é de lá que vem o `settings` do funil (#1536). */
  pipelines?: Row[];
  /** Propostas de reativação — o fecho encerra a viva do negócio (#6517). */
  reactivations?: Row[];
  /** Simula o `error` que o Postgres devolveria no UPDATE de `crm_leads`. */
  updateError?: { code?: string; message?: string };
} = {}) {
  const tables: Record<string, Row[]> = {
    crm_leads: leads,
    crm_stages: stages,
    crm_pipelines: pipelines,
    crm_lead_activities: [],
    crm_lead_reactivations: reactivations,
  };
  const updates: Row[] = [];
  const rpcs: string[] = [];
  /** Tabelas em que houve INSERT — é por aqui que se prova "sem item na Central". */
  const insertedInto: string[] = [];

  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const orders: Array<[string, boolean]> = [];
    let limit: number | undefined;
    let patch: Row | undefined;
    let operation: "select" | "update" | "insert" = "select";
    let insertRow: Row | undefined;

    const builder = {
      select: () => {
        // `update(...).select("id")` continua sendo o update: devolve as linhas que ele alcançou.
        if (operation !== "update") operation = "select";
        return builder;
      },
      update: (value: Row) => {
        operation = "update";
        patch = value;
        updates.push(value);
        return builder;
      },
      insert: (value: Row) => {
        operation = "insert";
        insertRow = value;
        insertedInto.push(table);
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      },
      order: (column: string, options?: { ascending?: boolean }) => {
        orders.push([column, options?.ascending ?? true]);
        return builder;
      },
      limit: (value: number) => {
        limit = value;
        return builder;
      },
      maybeSingle: async () => {
        const rows = [...(tables[table] ?? [])]
          .filter((row) => filters.every(([column, value]) => row[column] === value))
          .sort((a, b) => {
            for (const [column, ascending] of orders) {
              const diff = Number(a[column] ?? 0) - Number(b[column] ?? 0);
              if (diff !== 0) return ascending ? diff : -diff;
            }
            return 0;
          })
          .slice(0, limit);
        return { data: rows[0] ?? null, error: null };
      },
      then: async (resolve: (value: unknown) => unknown) => {
        if (operation === "update") {
          if (table === "crm_leads" && updateError) {
            return resolve({ data: null, error: updateError });
          }
          const rows = tables[table] ?? [];
          const alcancadas: Row[] = [];
          for (const row of rows) {
            if (filters.every(([column, value]) => row[column] === value)) {
              alcancadas.push(row);
              Object.assign(row, patch);
              const stage = stages.find((candidate) => candidate.id === row.stage_id);
              if (stage?.is_won === true) {
                row.status = "won";
                row.closed_at ??= "2026-08-20T00:00:00.000Z";
              } else if (stage?.is_lost === true) {
                row.status = "lost";
                row.closed_at ??= "2026-08-20T00:00:00.000Z";
              }
            }
          }
          return resolve({ data: alcancadas.map((row) => ({ id: row.id })), error: null });
        } else if (operation === "insert" && insertRow) {
          (tables[table] ??= []).push(insertRow);
        }
        return resolve({ data: null, error: null });
      },
    };

    return builder;
  }

  return {
    client: { from, rpc: async (name: string) => (rpcs.push(name), { error: null }) },
    tables,
    updates,
    rpcs,
    insertedInto,
  };
}

function baseLead(overrides: Row = {}): Row {
  return {
    id: LEAD,
    organization_id: ORG,
    pipeline_id: PIPELINE,
    stage_id: OPEN_STAGE,
    status: "open",
    position_in_stage: 1000,
    contact_id: null,
    closed_at: null,
    lost_reason: null,
    value_cents: 1000,
    currency: "BRL",
    ...overrides,
  };
}

function baseStages(overrides: Row = {}) {
  return [
    { id: OPEN_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: false, is_archived: false, position: 1, name: "Aberto" },
    { id: WON_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 2, name: "Pago", ...overrides },
    { id: LOST_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: true, is_archived: false, position: 3, name: "Perdido" },
  ];
}

describe("encerraDemanda", () => {
  beforeEach(() => vi.clearAllMocks());

  it("retorna lost_reason_required antes de consultar o banco", async () => {
    const db = makeDb();

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "lost", motivo: "  " }),
    ).rejects.toMatchObject({ code: "validation_failed", status: 422 });
    expect(db.updates).toEqual([]);
    expect(db.rpcs).toEqual([]);
  });

  it("não usa stage terminal arquivado", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages({ is_archived: true }),
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({ code: "pipeline_no_won_stage", status: 422 });
    expect(db.updates).toEqual([]);
  });

  // O `.order("position")` da consulta não tinha guarda: sabotado sozinho, os
  // sete casos ficavam verdes. Um funil com DUAS etapas de ganho é comum de
  // verdade — "Pago" e "Pago parcial", "Fechado" e "Fechado com desconto" —, e
  // sem ordem determinística o Postgres devolve qualquer uma das duas, o que faz
  // o MESMO negócio cair em etapas diferentes entre uma execução e a seguinte.
  // As etapas entram aqui na ordem INVERSA da posição de propósito: sem o
  // `.order`, o dublê preserva a ordem de inserção e a asserção pega a errada.
  it("entre duas etapas de ganho, escolhe a de menor posição — e não a primeira que o banco devolver", async () => {
    const SEGUNDA_GANHO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const db = makeDb({
      leads: [baseLead()],
      stages: [
        { id: OPEN_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: false, is_archived: false, position: 1, name: "Aberto" },
        { id: SEGUNDA_GANHO, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 9, name: "Pago parcial" },
        { id: WON_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 2, name: "Pago" },
      ],
    });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(db.updates[0]).toMatchObject({ stage_id: WON_STAGE });
  });

  it("entra no TOPO da stage (#3461), preserva a fonte única de evento e fecha como ganho", async () => {
    // Dois já ganhos, o de MENOR posição no fim da lista: o encerrado entra um
    // passo acima do primeiro da coluna (2000 − 1000), nunca abaixo do último.
    const db = makeDb({
      leads: [
        baseLead(),
        baseLead({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", stage_id: WON_STAGE, position_in_stage: 4000, status: "won" }),
        baseLead({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", stage_id: WON_STAGE, position_in_stage: 2000, status: "won" }),
      ],
      stages: baseStages(),
    });

    const result = await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE, position_in_stage: 1000 });
    expect(db.updates[0]).toMatchObject({ stage_id: WON_STAGE, position_in_stage: 1000 });
    expect(db.rpcs).toEqual([]);
  });

  it("não alcança lead de outra organização", async () => {
    const db = makeDb({
      leads: [baseLead({ organization_id: OTHER_ORG })],
      stages: baseStages(),
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(db.updates).toEqual([]);
  });

  it("é idempotente quando o lead já está ganho", async () => {
    const lead = baseLead({ status: "won", stage_id: WON_STAGE, closed_at: "2026-08-19T00:00:00.000Z" });
    const db = makeDb({ leads: [lead], stages: baseStages() });

    const result = await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(result).toMatchObject({ jaEstava: true, lead });
    expect(db.updates).toEqual([]);
    expect(db.rpcs).toEqual([]);
  });

  it("o fecho humano (sem `travaOtimista`) segue sem trava: não filtra status nem etapa de origem", async () => {
    const db = makeDb({ leads: [baseLead()], stages: baseStages() });
    const filtrosDoUpdate: Array<[string, unknown]> = [];
    const fromOriginal = db.client.from;
    db.client.from = (table: string) => {
      const b = fromOriginal(table);
      const eqOriginal = b.eq;
      let ehUpdate = false;
      const updOriginal = b.update;
      b.update = (v: Row) => ((ehUpdate = true), updOriginal(v));
      b.eq = (c: string, v: unknown) => (ehUpdate && table === "crm_leads" && filtrosDoUpdate.push([c, v]), eqOriginal(c, v));
      return b;
    };

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(filtrosDoUpdate.map(([c]) => c).sort()).toEqual(["id", "organization_id"]);
  });

  it("com `travaOtimista`: negócio já PERDIDO na leitura do fecho → 409 state_conflict e nenhum update", async () => {
    const db = makeDb({ leads: [baseLead({ status: "lost", stage_id: LOST_STAGE })], stages: baseStages() });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won", travaOtimista: true }),
    ).rejects.toMatchObject({ code: "state_conflict", status: 409 });
    expect(db.updates).toEqual([]);
  });

  it("com `travaOtimista`: o card mudou entre a leitura e a escrita → o update não alcança linha e vira 409 state_conflict", async () => {
    const db = makeDb({ leads: [baseLead()], stages: baseStages() });
    // Um humano arrasta o card enquanto o fecho valida a régua (a leitura de settings do funil).
    // Troca a LINHA (o dublê devolve a linha por referência ao fecho).
    const fromOriginal = db.client.from;
    db.client.from = (table: string) => {
      if (table === "crm_pipelines") db.tables.crm_leads!.splice(0, 1, baseLead({ stage_id: LOST_STAGE, status: "lost" }));
      return fromOriginal(table);
    };

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won", travaOtimista: true }),
    ).rejects.toMatchObject({ code: "state_conflict", status: 409 });
    expect(db.tables.crm_leads?.[0]).toMatchObject({ stage_id: LOST_STAGE, status: "lost" });
  });

  // BUG REPRODUZIDO (crm.fabrasoftware.com.br): a recusa de
  // `fn_validate_lost_reason_required` (22023 `lost_reason_invalid`) chegava
  // como 500 `internal_error` com o texto cru do Postgres — `/lose` e `/win`
  // eram os únicos dois caminhos que não aplicavam a "rede de segurança" (#917)
  // que `move`, `bulk` e `clone` já usam via `recusaDeMotivoDaPerdaPeloBanco`.
  it("traduz a recusa do banco por motivo fora do vocabulário em 422 lost_reason_invalid, não 500", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      updateError: { code: "22023", message: "lost_reason_invalid: Lead optou em outra solução" },
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "lost",
        motivo: "Lead optou em outra solução",
      }),
    ).rejects.toMatchObject({ code: "lost_reason_invalid", status: 422 });
  });

  // ── CAMPOS OBRIGATÓRIOS E MOTIVO DE GANHO (issue #1536) ────────────────────
  //
  // O caminho 3 dos SEIS (o botão ganhar/perder — e com ele `/win`, `/lose`,
  // `crm_close_demand` e o fecho da ação, que todos passam por esta função).
  const FUNIL_EXIGENTE = [
    {
      id: PIPELINE,
      organization_id: ORG,
      settings: {
        won_reason_required: true,
        won_reasons: ["Renovação"],
        fields: [
          {
            key: "concorrente",
            label: "Concorrente",
            type: "text",
            obrigatorio_em: { ao_perder: true },
          },
        ],
      },
    },
  ];

  it("fecho como PERDIDO sem o campo exigido: 422 required_fields_missing e nenhum update", async () => {
    const db = makeDb({
      leads: [baseLead({ custom_fields: {} })],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "lost",
        motivo: "price",
      }),
    ).rejects.toMatchObject({
      code: "required_fields_missing",
      status: 422,
      details: { faltando: [{ chave: "concorrente", rotulo: "Concorrente" }] },
    });
    expect(db.updates).toEqual([]);
  });

  it("mesmo fecho com o campo preenchido passa (controle negativo do anterior)", async () => {
    const db = makeDb({
      leads: [baseLead({ custom_fields: { concorrente: "ACME" } })],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "lost",
      motivo: "price",
    });
    expect(result.lead).toMatchObject({ status: "lost" });
    expect(db.updates[0]).toMatchObject({ lost_reason: "price" });
  });

  it("ganho com motivo exigido ausente: o `won_reason` é o faltando do MESMO contrato", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({
      code: "required_fields_missing",
      status: 422,
      details: { faltando: [{ chave: "won_reason", rotulo: "Motivo do ganho" }] },
    });
    expect(db.updates).toEqual([]);
  });

  it("ganho com o motivo exigido: grava won_reason NA MESMA escrita que fecha", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
      motivo: "Renovação",
    });

    expect(result.lead).toMatchObject({ status: "won", won_reason: "Renovação" });
    expect(db.updates[0]).toMatchObject({ won_reason: "Renovação", stage_id: WON_STAGE });
  });

  it("motivo de ganho fora da lista do funil: 422 won_reason_invalid antes do update", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "won",
        motivo: "Mentira comercial",
      }),
    ).rejects.toMatchObject({ code: "won_reason_invalid", status: 422 });
    expect(db.updates).toEqual([]);
  });

  it("ganho SEM exigência e sem lista segue como hoje: fecha sem motivo nenhum (critério 3)", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: [{ id: PIPELINE, organization_id: ORG, settings: {} }],
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
    });
    expect(result.lead).toMatchObject({ status: "won" });
    expect(db.updates[0]).not.toHaveProperty("won_reason");
  });

  it("mantém 500 internal_error para um erro de banco que não é sobre o motivo da perda", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      updateError: { code: "53300", message: "too many connections" },
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "lost", motivo: "price" }),
    ).rejects.toMatchObject({ code: "internal_error", status: 500 });
  });
});

// ── A PROPOSTA DE RETOMADA NÃO SOBREVIVE AO FECHO (#6517) ────────────────────
//
// O fecho por ganho, por perda e pela troca de funil (`moved_to_another_pipeline`)
// desfaz a pergunta "retomar?": a proposta viva é encerrada aqui, sem item na
// Central. Sem esta chamada, a proposta segue `pending` no card depois do fecho
// e o vencimento ainda abriria alarme sobre um negócio que já saiu do quadro.
describe("encerraDemanda — proposta de reativação viva (#6517)", () => {
  const PROPOSTA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const OUTRO_LEAD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["won", null],
    ["lost", "price"],
    ["lost", "moved_to_another_pipeline"],
  ] as const)(
    "fecho %s (motivo %s) encerra a proposta pending sem abrir item na Central",
    async (desfecho, motivo) => {
      const proposta: Row = {
        id: PROPOSTA,
        organization_id: ORG,
        lead_id: LEAD,
        status: "pending",
        decided_at: null,
        expires_at: "2026-08-01T00:00:00.000Z",
      };
      const db = makeDb({
        leads: [baseLead()],
        stages: baseStages(),
        reactivations: [proposta],
      });

      await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho, motivo });

      expect(proposta.status).toBe("expired");
      expect(proposta.decided_at).toEqual(expect.any(String));
      expect(db.insertedInto).not.toContain("agent_inbox_items");
    },
  );

  it("proposta de outro negócio não é tocada pelo fecho", async () => {
    const outra: Row = {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      organization_id: ORG,
      lead_id: OUTRO_LEAD,
      status: "pending",
      decided_at: null,
      expires_at: "2026-08-01T00:00:00.000Z",
    };
    const db = makeDb({ leads: [baseLead()], stages: baseStages(), reactivations: [outra] });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(outra.status).toBe("pending");
    expect(outra.decided_at).toBeNull();
    expect(db.insertedInto).not.toContain("agent_inbox_items");
  });
});

// ── O FINANCEIRO DO FECHO (#3602, fatia 5) ───────────────────────────────────
//
// `encerraDemanda` é a porta compartilhada do botão Ganhar/Perder: `/win`,
// `/lose`, a origem do clone, `create_or_move_lead`, o `crm_close_demand` (MCP),
// o cold call e a troca de funil. Uma chamada aqui cobre TODAS — e é o que se
// mede: ganho com `recurring_value_cents` cria o molde UMA vez (a segunda
// chamada não duplica), perda desativa, e negócio que já estava no desfecho
// retorna antes de tocar no financeiro.
describe("encerraDemanda — o financeiro do fecho (#3602, fatia 5)", () => {
  const CRIADO_EM = "2026-03-05T23:30:00.000Z";
  const ATOR = ctx.actor.type === "user" ? ctx.actor.id : null;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("ganhar com recorrência declarada cria o molde UMA vez, com os dados do negócio", async () => {
    const db = makeDb({
      leads: [baseLead({ recurring_value_cents: 50_000, created_at: CRIADO_EM })],
      stages: baseStages(),
    });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(molde.recorrenciaDoNegocio).toHaveBeenCalledTimes(1);
    expect(molde.recorrenciaDoNegocio).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: ORG,
        leadId: LEAD,
        pipelineId: PIPELINE,
        valorCents: 50_000,
        criadoEm: CRIADO_EM,
        userId: ATOR,
      }),
    );
    expect(molde.desativaRecorrenciaDoNegocio).not.toHaveBeenCalled();
  });

  it("ganhar DUAS vezes não duplica: a segunda chamada nem chega ao financeiro", async () => {
    const db = makeDb({
      leads: [baseLead({ recurring_value_cents: 50_000, created_at: CRIADO_EM })],
      stages: baseStages(),
    });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });
    const segunda = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
    });

    expect(segunda.jaEstava).toBe(true);
    expect(molde.recorrenciaDoNegocio).toHaveBeenCalledTimes(1);
  });

  it("ganhar SEM recorrência declarada não toca no financeiro", async () => {
    const db = makeDb({
      leads: [baseLead({ recurring_value_cents: null, created_at: CRIADO_EM })],
      stages: baseStages(),
    });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(molde.recorrenciaDoNegocio).not.toHaveBeenCalled();
    expect(molde.desativaRecorrenciaDoNegocio).not.toHaveBeenCalled();
  });

  it("perder desativa o molde DAQUELE negócio, e não cria outro", async () => {
    const db = makeDb({
      leads: [baseLead({ recurring_value_cents: 50_000, created_at: CRIADO_EM })],
      stages: baseStages(),
    });

    await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "lost",
      motivo: "price",
    });

    expect(molde.desativaRecorrenciaDoNegocio).toHaveBeenCalledTimes(1);
    expect(molde.desativaRecorrenciaDoNegocio).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      leadId: LEAD,
    });
    expect(molde.recorrenciaDoNegocio).not.toHaveBeenCalled();
  });

  it("financeiro fora do ar NÃO derruba o fecho: o negócio fecha igual", async () => {
    molde.recorrenciaDoNegocio.mockRejectedValueOnce(new Error("banco fora"));
    const db = makeDb({
      leads: [baseLead({ recurring_value_cents: 50_000, created_at: CRIADO_EM })],
      stages: baseStages(),
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
    });

    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE });
  });
});
