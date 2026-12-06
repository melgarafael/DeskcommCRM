import { describe, expect, it, vi } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import type { FollowupGateDb } from "@/lib/followup/agent-followup-gate";
import { aplicaGatilhoDeEtapa, createSupabaseGatilhoEtapaDb } from "@/lib/followup/gatilho-etapa";
import type { GatilhoEtapaDb } from "@/lib/followup/gatilho-etapa";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "77777777-7777-4777-8777-777777777777";
const NEGOCIO = "33333333-3333-4333-8333-333333333333";
const ETAPA_A = "55555555-5555-4555-8555-555555555555";
const ETAPA_B = "66666666-6666-4666-8666-666666666666";
const CONVERSA_DO_EVENTO = "88888888-8888-4888-8888-888888888888";
const CONVERSA_NOVA = "99999999-9999-4999-8999-999999999999";

function fronteira(conversationId: string) {
  return {
    organization_id: ORG,
    contact_id: CONTATO,
    conversation_id: conversationId,
    service_revision: 1,
    demanda_id: null,
    demanda_revision: null,
    status: "open",
    demanda_fechada_em: null,
  };
}

/**
 * Dublê do client service-role: registra a ORDEM das RPCs e o que foi inserido.
 *
 * `origem` é a resposta de `fn_service_event_origin` (a resolução da fronteira a
 * partir do evento) e `abertura` a de `fn_service_begin` (abrir atendimento).
 */
function adminFalso(respostas: {
  origem: { data: unknown; error: { code?: string; message?: string } | null };
  abertura?: { data: unknown; error: { code?: string; message?: string } | null };
}) {
  const chamadas: string[] = [];
  const inseridos: Array<Record<string, unknown>> = [];
  return {
    chamadas,
    inseridos,
    rpc: async (nome: string) => {
      chamadas.push(nome);
      if (nome === "fn_service_event_origin") return respostas.origem;
      if (nome === "fn_service_begin") return respostas.abertura ?? { data: null, error: null };
      // O `serviceForEvent` confere a fronteira resolvida contra a VIGENTE antes
      // de devolvê-la (`assertServiceBoundarySupabase`). O dublê devolve a mesma
      // fronteira que acabou de resolver — é o estado "nada mudou desde então".
      if (nome === "fn_service_boundary") {
        const resolvida = respostas.origem.data as { conversation_id?: string } | null;
        return { data: fronteira(resolvida?.conversation_id ?? CONVERSA_DO_EVENTO), error: null };
      }
      throw new Error(`rpc inesperada: ${nome}`);
    },
    from: (tabela: string) => {
      if (tabela !== "followup_enrollments") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        insert: (valores: Record<string, unknown>) => {
          inseridos.push(valores);
          return {
            select: () => ({
              maybeSingle: async () => ({ data: { id: "enrollment-1" }, error: null }),
            }),
          };
        },
      };
    },
  };
}

const entrada = {
  organization_id: ORG,
  pointer_id: "pointer-1",
  version_id: "version-1",
  contact_id: CONTATO,
  lead_id: NEGOCIO,
  current_node_id: "trigger",
  event_id: "11111111-1111-4111-8111-111111111111",
  agent_id: null,
};

describe("inscrição do gatilho de etapa — a fila nasce com ou sem fronteira do evento (#5501)", () => {
  it("origem do evento SERVE: inscreve com a fronteira do evento e não abre atendimento novo", async () => {
    const admin = adminFalso({ origem: { data: fronteira(CONVERSA_DO_EVENTO), error: null } });
    const db = createSupabaseGatilhoEtapaDb(admin as never);

    const r = await db.insereEnrollment(entrada);

    expect(r).toEqual({ inserted: true, id: "enrollment-1" });
    expect(admin.chamadas).toContain("fn_service_event_origin");
    expect(admin.chamadas).not.toContain("fn_service_begin");
    expect(admin.inseridos[0]).toMatchObject({ conversation_id: CONVERSA_DO_EVENTO });
  });

  it("origem do evento NÃO serve (snapshot obsoleto): abre o atendimento e inscreve assim mesmo", async () => {
    const admin = adminFalso({
      origem: { data: null, error: { code: "40001", message: "service_stale" } },
      abertura: { data: fronteira(CONVERSA_NOVA), error: null },
    });
    const db = createSupabaseGatilhoEtapaDb(admin as never);

    const r = await db.insereEnrollment(entrada);

    expect(r).toEqual({ inserted: true, id: "enrollment-1" });
    expect(admin.chamadas).toEqual(["fn_service_event_origin", "fn_service_begin"]);
    expect(admin.inseridos[0]).toMatchObject({ conversation_id: CONVERSA_NOVA });
  });

  it("sem número conectado: recusa com motivo próprio, sem vazar a exceção do banco", async () => {
    const admin = adminFalso({
      origem: { data: null, error: { code: "40001", message: "service_stale" } },
      abertura: { data: null, error: { code: "P0002", message: "service_channel_not_found" } },
    });
    const db = createSupabaseGatilhoEtapaDb(admin as never);

    const r = await db.insereEnrollment(entrada);

    expect(r).toEqual({ inserted: false, id: null, reason: "sem_canal" });
    expect(admin.inseridos).toEqual([]);
  });
});

/**
 * OS TRÊS CAMINHOS ATÉ A FILA — o que a issue #5501 cobra.
 *
 * Um negócio entra na etapa alvo por (a) arrasto no quadro, (b) criação já na
 * etapa (campanha de Prospecção) e (c) `crm_move_lead_stage` (MCP/API). Os dois
 * primeiros chegam ao motor como `lead.stage_changed` e `lead.created`; o
 * terceiro reusa o escritor do MCP e chega como `lead.stage_changed` com o
 * `service_origin` do comando. O motor é UM só, e é ele que inscreve.
 */
function motorDb(): { db: GatilhoEtapaDb; gate: FollowupGateDb; inscritos: string[] } {
  const inscritos: string[] = [];
  return {
    inscritos,
    db: {
      async carregaPointersDeEtapa() {
        return [{ id: "pointer-1", organization_id: ORG, active_version_id: "version-1", stage_id: ETAPA_B }];
      },
      async carregaContatoDoNegocio() {
        return CONTATO;
      },
      async carregaNoDeGatilho() {
        return { id: "trigger", pedeAgente: false };
      },
      async insereEnrollment(input) {
        inscritos.push(input.lead_id ?? "");
        return { inserted: true, id: `enrollment-${inscritos.length}` };
      },
      async insereEventoDoEnrollment() {},
    },
    gate: { async loadEnabledPublishedFollowupAgents() { return []; } },
  };
}

function evento(
  eventType: "lead.stage_changed" | "lead.created",
  payload: Record<string, unknown>,
): EventRow {
  return {
    id: "ev-1",
    organization_id: ORG,
    event_type: eventType,
    entity_kind: "crm_lead",
    entity_id: NEGOCIO,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

describe("os três caminhos que fazem o negócio ENTRAR na etapa", () => {
  it("(a) arrasto no quadro — lead.stage_changed sem origem", async () => {
    const { db, gate, inscritos } = motorDb();
    const resumo = await aplicaGatilhoDeEtapa(
      { db, gateDb: gate, clock: () => new Date() },
      evento("lead.stage_changed", { from_stage_id: ETAPA_A, to_stage_id: ETAPA_B }),
    );
    expect(resumo.enrolled).toBe(1);
    expect(inscritos).toEqual([NEGOCIO]);
  });

  it("(b) criação já na etapa (Prospecção) — lead.created com stage_id", async () => {
    const { db, gate, inscritos } = motorDb();
    const resumo = await aplicaGatilhoDeEtapa(
      { db, gateDb: gate, clock: () => new Date() },
      evento("lead.created", { stage_id: ETAPA_B }),
    );
    expect(resumo.enrolled).toBe(1);
    expect(inscritos).toEqual([NEGOCIO]);
  });

  it("(c) crm_move_lead_stage (MCP/API) — lead.stage_changed com o service_origin do comando", async () => {
    const { db, gate, inscritos } = motorDb();
    const resumo = await aplicaGatilhoDeEtapa(
      { db, gateDb: gate, clock: () => new Date() },
      evento("lead.stage_changed", {
        from_stage_id: ETAPA_A,
        to_stage_id: ETAPA_B,
        service_origin: { kind: "command", observed: { absent: true } },
      }),
    );
    expect(resumo.enrolled).toBe(1);
    expect(inscritos).toEqual([NEGOCIO]);
  });
});
