/**
 * G3-02 + G6-01 (INB-12) — crm_request_human_handoff v2.
 *
 * Prova, contra a tool REAL (ctx.supabase mockado, triggerHandoff mockado):
 *  - a escolha do destino usa o roteamento G5 (loadEligibleAttendants +
 *    selectRoundRobin) — DETERMINÍSTICO sobre elegíveis, NÃO o antigo
 *    pickRoundRobinAssignee random sobre user_organizations;
 *  - com elegível: rpc fn_channel_routing_claim p_reason='handoff' + retorno
 *    estruturado { assigned_to };
 *  - target_user_id elegível: atribui ao alvo;
 *  - sem elegível: fila — assignee_kind limpo + evento reason='handoff' from/to
 *    null + retorno { queued:true, position }.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import type * as Origem from "@/lib/atendimento/origem";
import { assertServiceBoundarySupabase, beginServiceAtOrigin } from "@/lib/atendimento/origem";
import { logger } from "@/lib/logger";
import { crmRequestHumanHandoff } from "@/lib/mcp/tools/handoff";
import type { McpContext } from "@/lib/mcp/types";
import { getQueuePosition } from "@/lib/routing/queue";

vi.mock("@/lib/ai/handoff/orchestrator", () => ({ triggerHandoff: vi.fn() }));
// O atendimento de verdade, com as duas funções observáveis: só o caso que as
// programa muda o que elas respondem.
vi.mock("@/lib/atendimento/origem", async (original) => {
  const real = await original<typeof Origem>();
  return {
    ...real,
    beginServiceAtOrigin: vi.fn(real.beginServiceAtOrigin),
    assertServiceBoundarySupabase: vi.fn(real.assertServiceBoundarySupabase),
  };
});
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID = "44444444-4444-4444-8444-444444444444";
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_B = "33333333-3333-4333-8333-333333333333";

interface Query {
  table: string;
  select: string | null;
  count: boolean;
  terminal: "maybeSingle" | "then";
}

interface StubState {
  /** atendentes em attendant_availability (is_available=true). */
  attendants: Array<{ user_id: string; capacity: number; schedule: unknown }>;
  queuePositionCount: number;
  /** A leitura da posição na fila (a contagem em `conversations`) responde com erro. */
  erroDaPosicao?: { message: string; code?: string };
  allowed?: string[];
  claimResult?: string;
  /** O que `fn_request_channel_routing` devolve como erro (a entrada na fila não conclui). */
  erroDaFila?: { message: string };
  /** A leitura de quem pode receber (`attendant_availability`) não conclui. */
  erroDosElegiveis?: { message: string };
  /** A gravação que põe a conversa na fila (`assignee_kind`) não conclui. */
  erroDoKind?: { message: string };
  /** A gravação da fila não pega linha nenhuma: alguém ficou com a conversa no meio do caminho. */
  semLinhaNaFila?: boolean;
  /** A leitura de quem ficou com a conversa não conclui. */
  erroDoDono?: { message: string };
  /** Conversa com contato: a ferramenta abre o atendimento e o confere antes de atribuir. */
  contatoDaConversa?: string;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  updates: Array<{ table: string; values: Record<string, unknown> }>;
  inserts: Array<{ table: string; values: Record<string, unknown> }>;
}

function makeSupabaseStub(state: StubState) {
  const from = (table: string) => {
    const q: Query = { table, select: null, count: false, terminal: "then" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: (cols: string, opts?: { head?: boolean }) => {
        q.select = cols;
        q.count = Boolean(opts?.head);
        return chain;
      },
      eq: () => chain,
      is: () => chain,
      in: () => chain,
      lte: () => chain,
      order: () => chain,
      limit: () => chain,
      update: (values: Record<string, unknown>) => {
        state.updates.push({ table, values });
        return chain;
      },
      insert: (values: Record<string, unknown>) => {
        state.inserts.push({ table, values });
        return Promise.resolve({ data: null, error: null });
      },
      maybeSingle: () => {
        if (table === "conversations" && q.select === "assigned_to_user_id" && state.erroDoDono) {
          return Promise.resolve({ data: null, error: state.erroDoDono });
        }
        if (table === "conversations") {
          return Promise.resolve({
            data: {
              id: CONV_ID,
              organization_id: ORG_ID,
              contact_id: state.contatoDaConversa ?? null, channel_session_id: CONV_ID, assigned_to_user_id: null,
              last_inbound_at: null,
            },
            error: null,
          });
        }
        if (table === "channel_sessions") return Promise.resolve({ data: { id: CONV_ID }, error: null });
        if (table === "channel_routing_policies") return Promise.resolve({ data: state.allowed ? { id: "policy" } : null, error: null });
        return Promise.resolve({ data: null, error: null }); // crm_leads lookup
      },
      then: (resolve: (v: unknown) => unknown) => {
        let result: { data?: unknown; count?: number | null; error: { message: string } | null } = { data: [], error: null };
        if (table === "user_organizations") result = { data: state.attendants.map(a => ({ user_id: a.user_id })), error: null };
        else if (table === "channel_routing_responsibles") result = { data: (state.allowed ?? []).map(user_id => ({ user_id })), error: null };
        else if (table === "conversations" && state.updates.length) result = { data: [{ id: CONV_ID }], error: null };
        if (table === "attendant_availability") result = { data: state.attendants, error: null };
        else if (table === "conversations" && q.count) result = { count: state.queuePositionCount, error: null };
        if (table === "conversations" && q.count && state.erroDaPosicao) result = { data: null, count: null, error: state.erroDaPosicao };
        if (table === "attendant_availability" && state.erroDosElegiveis) result = { data: null, error: state.erroDosElegiveis };
        if (table === "conversations" && state.updates.length && !q.count) {
          if (state.erroDoKind) result = { data: null, error: state.erroDoKind };
          else if (state.semLinhaNaFila) result = { data: [], error: null };
        }
        return Promise.resolve(result).then(resolve);
      },
    };
    return chain;
  };
  return {
    from,
    rpc: (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      if (fn === "fn_request_channel_routing" && state.erroDaFila) return Promise.resolve({ data: null, error: state.erroDaFila });
      return Promise.resolve({ data: fn === "fn_channel_routing_claim" ? state.claimResult ?? "assigned" : null, error: null });
    },
  };
}

function makeCtx(state: StubState): McpContext {
  return {
    organizationId: ORG_ID,
    role: "agent",
    actor: { type: "user", id: AGENT_ID },
    apiTokenId: "tok",
    requestId: "req",
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    supabase: makeSupabaseStub(state) as any,
  } as McpContext;
}

function stubState(over: Partial<StubState> = {}): StubState {
  return {
    attendants: [{ user_id: AGENT_ID, capacity: 5, schedule: {} }],
    queuePositionCount: 4,
    rpcCalls: [],
    updates: [],
    inserts: [],
    ...over,
  };
}

const baseInput = {
  conversation_id: CONV_ID,
  reason: "cliente pediu humano",
  urgency: "normal" as const,
  target_user_id: undefined,
  metadata: undefined,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(triggerHandoff).mockResolvedValue({ triggered: true, reason: "requested_human" });
});

describe("crm_request_human_handoff v2 (INB-12 — roteamento G5 unificado)", () => {
  it("com elegível: selectRoundRobin determinístico ⇒ fn_channel_routing_claim reason='handoff'", async () => {
    const state = stubState();
    const result = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as {
      assigned_to: string | null;
      queued: boolean;
      position: number | null;
    };

    expect(state.rpcCalls).toEqual([
      {
        fn: "fn_channel_routing_claim",
        args: {
          p_org: ORG_ID, p_conversation: CONV_ID, p_channel: CONV_ID, p_user: AGENT_ID,
          p_reason: "handoff", p_schedule: {},
        },
      },
    ]);
    expect(result.assigned_to).toBe(AGENT_ID);
    expect(result.queued).toBe(false);
    expect(result.position).toBeNull();
    expect(state.inserts).toEqual([]);
  });

  it("target_user_id elegível ⇒ atribui ao alvo (não ao rodízio)", async () => {
    const state = stubState({
      attendants: [
        { user_id: AGENT_ID, capacity: 5, schedule: {} },
        { user_id: AGENT_B, capacity: 5, schedule: {} },
      ],
    });
    const result = (await crmRequestHumanHandoff.handler(
      { ...baseInput, target_user_id: AGENT_B },
      makeCtx(state),
    )) as { assigned_to: string | null };

    expect(state.rpcCalls[0]?.args.p_user).toBe(AGENT_B);
    expect(result.assigned_to).toBe(AGENT_B);
  });

  it("sem elegível: fila — kind limpo + evento reason='handoff' + queued+position", async () => {
    const state = stubState({ attendants: [], queuePositionCount: 4 });
    const result = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as {
      assigned_to: string | null;
      queued: boolean;
      position: number | null;
    };

    expect(result.assigned_to).toBeNull();
    expect(result.queued).toBe(true);
    expect(result.position).toBe(4);
    expect(state.rpcCalls).toEqual([{ fn: "fn_request_channel_routing", args: { p_org: ORG_ID, p_conversation: CONV_ID } }]);
    expect(state.updates).toContainEqual({
      table: "conversations",
      values: { assignee_kind: null },
    });
    expect(state.inserts).toEqual([]);
  });
  it("alvo fora da política não recebe; lista vazia permanece na fila", async () => {
    const state = stubState({ allowed: [] });
    const result = await crmRequestHumanHandoff.handler({ ...baseInput, target_user_id: AGENT_ID }, makeCtx(state));
    expect(result).toMatchObject({ assigned_to: null, queued: true });
    expect(state.rpcCalls.some(c => c.fn === "fn_channel_routing_claim")).toBe(false);
  });
  it("perda por revogação no claim não troca por alguém fora da lista", async () => {
    const state = stubState({ allowed: [AGENT_ID], claimResult: "candidate_revoked" });
    expect(await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))).toMatchObject({ assigned_to: null, queued: true });
    expect(state.rpcCalls.filter(c => c.fn === "fn_channel_routing_claim")).toHaveLength(1);
    expect(state.rpcCalls.at(-1)?.fn).toBe("fn_request_channel_routing");
  });

});

/**
 * A conferência do atendimento e a entrada na fila vêm DEPOIS de o orquestrador
 * registrar a passagem (aviso ao cliente, conversa pendente, automático
 * calado). Se um desses passos não conclui, mandar "tentar de novo" está
 * errado: a chamada repetida não refaz a passagem.
 */
describe("crm_request_human_handoff · um passo não concluiu depois de a passagem já estar registrada", () => {
  const DETALHE = "detalhe-sentinela do teste 4b2d, linha 9";

  function esperaParteJaGravada(erro: Error | null, onde: string) {
    expect(erro?.message).toContain("JÁ foi gravada");
    expect(erro?.message).toContain("request_id req ");
    expect(erro?.message).not.toMatch(/tente de novo/i);
    expect(erro?.message).not.toContain(DETALHE);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      "[mcp] a ferramenta não concluiu",
      expect.objectContaining({ onde, request_id: "req", error: DETALHE }),
    );
  }

  const PASSOS: Array<[string, Partial<StubState>, string]> = [
    ["a gravação que põe a conversa na fila", { attendants: [], erroDoKind: { message: DETALHE } }, "crm_request_human_handoff.fila"],
    [
      "a leitura de quem ficou com a conversa",
      { attendants: [], semLinhaNaFila: true, erroDoDono: { message: DETALHE } },
      "crm_request_human_handoff.fila",
    ],
    ["o pedido de distribuição", { attendants: [], erroDaFila: { message: DETALHE } }, "crm_request_human_handoff.fila"],
  ];

  it.each(PASSOS)(
    "%s: a mensagem diz que parte já foi gravada, não manda tentar de novo, e o detalhe fica no log",
    async (_passo, estado, onde) => {
      const erro = await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState(estado))).then(
        () => null,
        (e: Error) => e,
      );

      // A passagem foi pedida ao orquestrador antes do passo que não concluiu.
      expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
      esperaParteJaGravada(erro, onde);
    },
  );

  it("a conferência do atendimento antes de atribuir: mesma mensagem, e o detalhe fica no log", async () => {
    const CONTATO = "66666666-6666-4666-8666-666666666666";
    vi.mocked(beginServiceAtOrigin).mockResolvedValueOnce({
      organization_id: ORG_ID,
      conversation_id: CONV_ID,
    } as never);
    vi.mocked(assertServiceBoundarySupabase).mockRejectedValueOnce({ message: DETALHE, code: "57014" });

    const state = stubState({ contatoDaConversa: CONTATO });
    const erro = await crmRequestHumanHandoff.handler(baseInput, makeCtx(state)).then(
      () => null,
      (e: Error) => e,
    );

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    esperaParteJaGravada(erro, "crm_request_human_handoff.atendimento");
    // Parou antes de atribuir.
    expect(state.rpcCalls).toEqual([]);
  });

  /** O passo parou numa recusa com nome: a mensagem traz o nome e o que esta chamada já gravou. */
  function esperaNomeComAPassagemRegistrada(erro: Error | null, nome: string, onde: string) {
    expect(erro?.message).toBe(
      `${nome}: a passagem JÁ foi registrada nesta chamada (a conversa saiu do atendimento automático). ` +
        "Não repita a passagem.",
    );
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      "[mcp] a ferramenta não concluiu",
      expect.objectContaining({ onde, request_id: "req", error: nome }),
    );
  }

  it("a conferência do atendimento para em `service_boundary_stale`: a mensagem traz o nome e diz que a passagem já foi registrada", async () => {
    vi.mocked(beginServiceAtOrigin).mockResolvedValueOnce({
      organization_id: ORG_ID,
      conversation_id: CONV_ID,
    } as never);
    vi.mocked(assertServiceBoundarySupabase).mockRejectedValueOnce(new StaleServiceBoundaryError());

    const state = stubState({ contatoDaConversa: "66666666-6666-4666-8666-666666666666" });
    const erro = await crmRequestHumanHandoff.handler(baseInput, makeCtx(state)).then(
      () => null,
      (e: Error) => e,
    );

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    esperaNomeComAPassagemRegistrada(erro, "service_boundary_stale", "crm_request_human_handoff.atendimento");
    // Parou antes de atribuir.
    expect(state.rpcCalls).toEqual([]);
  });
});

/**
 * A leitura de quem pode receber também vem DEPOIS de o orquestrador registrar
 * a passagem. Quando ela não conclui, a causa vai ao log e a conversa segue
 * para a fila, como quando ninguém pode receber agora: a resposta é a de fila.
 */
describe("crm_request_human_handoff · a leitura de quem pode receber não concluiu depois de a passagem já estar registrada", () => {
  const DETALHE = "detalhe-sentinela do teste 7c1e, linha 3";

  type RespostaDeFila = {
    handoff_recorded: boolean;
    assigned_to: string | null;
    assigned_to_user_id: string | null;
    queued: boolean;
    position: number | null;
    next_action: string;
  };

  /** A conversa entrou na fila, ninguém foi escolhido, e a causa está no log com o `request_id`. */
  function esperaFilaComACausaNoLog(r: RespostaDeFila, state: StubState, causa: string) {
    expect(r).toMatchObject({
      handoff_recorded: true,
      assigned_to: null,
      assigned_to_user_id: null,
      queued: true,
      position: 4,
    });
    expect(JSON.stringify(r)).not.toContain(causa);
    expect(state.updates).toEqual([{ table: "conversations", values: { assignee_kind: null } }]);
    expect(state.rpcCalls).toEqual([
      { fn: "fn_request_channel_routing", args: { p_org: ORG_ID, p_conversation: CONV_ID } },
    ]);
    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith("[mcp] a ferramenta não concluiu", {
      onde: "crm_request_human_handoff.elegiveis",
      organization_id: ORG_ID,
      request_id: "req",
      error: causa,
    });
  }

  it("sem `target_user_id`: a resposta é a de fila, ninguém é atribuído, e a causa fica no log", async () => {
    vi.mocked(triggerHandoff).mockResolvedValueOnce({
      triggered: true,
      reason: "requested_human",
      aviso: { avisado: true },
    });
    const state = stubState({ erroDosElegiveis: { message: DETALHE } });

    const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as RespostaDeFila;

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    esperaFilaComACausaNoLog(r, state, DETALHE);
    expect(r.next_action).toBe("O cliente já foi avisado de que uma pessoa vai assumir — encerre o turno.");
  });

  it("com `target_user_id`: a leitura feita antes da passagem conta como alvo não confirmado, e a resposta é a de fila", async () => {
    const state = stubState({ erroDosElegiveis: { message: DETALHE } });

    const r = (await crmRequestHumanHandoff.handler(
      { ...baseInput, target_user_id: AGENT_ID },
      makeCtx(state),
    )) as RespostaDeFila;

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(triggerHandoff).mock.calls[0]?.[0].pularEntregaAoDono).toBe(false);
    esperaFilaComACausaNoLog(r, state, DETALHE);
  });

  it("a leitura para numa recusa com nome (`routing_channel_invalid`): a resposta é a de fila, e o nome fica no log", async () => {
    const state = stubState({ erroDosElegiveis: { message: "routing_channel_invalid" } });

    const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as RespostaDeFila;

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    esperaFilaComACausaNoLog(r, state, "routing_channel_invalid");
  });

  it("a entrada na fila também não conclui: a mensagem diz que parte já foi gravada, e as duas causas ficam no log", async () => {
    const DETALHE_DA_FILA = "detalhe-sentinela do teste 7c1e, linha 8";
    const state = stubState({
      erroDosElegiveis: { message: DETALHE },
      erroDaFila: { message: DETALHE_DA_FILA },
    });

    const erro = await crmRequestHumanHandoff.handler(baseInput, makeCtx(state)).then(
      () => null,
      (e: Error) => e,
    );

    expect(vi.mocked(triggerHandoff)).toHaveBeenCalledTimes(1);
    expect(erro?.message).toContain("JÁ foi gravada");
    expect(erro?.message).toContain("request_id req ");
    expect(erro?.message).not.toMatch(/tente de novo/i);
    expect(erro?.message).not.toContain(DETALHE);
    expect(erro?.message).not.toContain(DETALHE_DA_FILA);
    expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(logger.error)).toHaveBeenNthCalledWith(
      1,
      "[mcp] a ferramenta não concluiu",
      expect.objectContaining({ onde: "crm_request_human_handoff.elegiveis", request_id: "req", error: DETALHE }),
    );
    expect(vi.mocked(logger.error)).toHaveBeenNthCalledWith(
      2,
      "[mcp] a ferramenta não concluiu",
      expect.objectContaining({ onde: "crm_request_human_handoff.fila", request_id: "req", error: DETALHE_DA_FILA }),
    );
    // Ninguém foi escolhido: só o pedido de distribuição foi tentado.
    expect(state.rpcCalls.map((c) => c.fn)).toEqual(["fn_request_channel_routing"]);
  });
});

/**
 * O QUE A RESPOSTA DIZ QUANDO O ORQUESTRADOR NÃO REGISTROU PASSAGEM NOVA.
 *
 * Quatro situações, quatro frases: a conversa já estava fora do atendimento
 * automático; a conversa não está no atendimento automático; o motor da
 * passagem não concluiu; e a recusa de sempre.
 */
describe("crm_request_human_handoff · o orquestrador não registrou passagem nova", () => {
  it.each(["idempotent_5s", "nao_elegivel:conversa_silenciada", "nao_elegivel:conversa_de_humano"])(
    "chamada repetida (%s): a resposta diz que a conversa já estava fora do atendimento automático",
    async (reason) => {
      vi.mocked(triggerHandoff).mockResolvedValueOnce({ triggered: false, reason });

      const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState()))) as {
        handoff_recorded: boolean;
        next_action: string;
      };

      expect(r.handoff_recorded).toBe(false);
      expect(r.next_action).toContain("já estava fora do atendimento automático");
      expect(r.next_action).not.toContain("não saiu");
      expect(r.next_action).toContain("não prometa nada novo ao cliente");
    },
  );

  it.each(["nao_elegivel:force_human", "nao_elegivel:ai_opt_out", "nao_elegivel:canal_desativado"])(
    "a conversa não está no atendimento automático (%s): a resposta diz que a passagem não foi registrada e que ninguém foi avisado",
    async (reason) => {
      vi.mocked(triggerHandoff).mockResolvedValueOnce({ triggered: false, reason });

      const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState()))) as {
        handoff_recorded: boolean;
        next_action: string;
      };

      expect(r.handoff_recorded).toBe(false);
      expect(r.next_action).toContain("A passagem não foi registrada");
      expect(r.next_action).toContain("ninguém foi avisado por esta chamada");
      expect(r.next_action).not.toContain("já estava fora");
      expect(r.next_action).not.toContain("não saiu do atendimento automático");
      expect(r.next_action).toContain("não prometa nada ao cliente");
      expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    },
  );

  it.each(["orchestrator_error", "elegibilidade_indeterminada", "conversation_not_found"])(
    "o motor da passagem não concluiu (%s): a resposta diz o que fazer, leva o request_id, e o motivo fica no log",
    async (reason) => {
      vi.mocked(triggerHandoff).mockResolvedValueOnce({ triggered: false, reason });
      const state = stubState();

      const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as {
        handoff_recorded: boolean;
        idempotent: boolean;
        next_action: string;
      };

      expect(r.handoff_recorded).toBe(false);
      expect(r.idempotent).toBe(false);
      expect(r.next_action).toContain("A passagem não concluiu");
      expect(r.next_action).toContain("Tente de novo em instantes");
      expect(r.next_action).toContain("request_id req ");
      expect(r.next_action).toContain("não prometa nada ao cliente");
      expect(r.next_action).not.toContain("já estava fora");
      expect(r.next_action).not.toContain("não saiu do atendimento automático");
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        "[mcp] a ferramenta não concluiu",
        expect.objectContaining({
          onde: "crm_request_human_handoff.passagem",
          request_id: "req",
          error: expect.stringContaining(reason),
        }),
      );
      // Sem passagem registrada, ninguém é escolhido nem entra na fila.
      expect(state.rpcCalls).toEqual([]);
    },
  );

  it("CONTROLE: a recusa que não é nenhuma das três segue com a frase de sempre, sem linha de falha", async () => {
    vi.mocked(triggerHandoff).mockResolvedValueOnce({
      triggered: false,
      reason: "contato_da_equipe:sem_repasse_por_clima",
    });

    const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState()))) as { next_action: string };

    expect(r.next_action).toContain("não saiu do atendimento automático");
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
  });
});

/**
 * #3804, item 3 de 04/11 — o `target_user_id` explícito vence o dono configurado.
 *
 * Com `settings.atendimento.destino_do_handoff` ligado, o orquestrador entrega a
 * conversa ao dono (negócio/carteira) ANTES de esta tool olhar o alvo — e o
 * bloco que respeita `target_user_id` era pulado. O dublê do orquestrador só
 * entrega ao dono quando NÃO recebe `pularEntregaAoDono`, que é exatamente o
 * contrato: quem decide pular é a tool, com os mesmos elegíveis do rodízio G5.
 */
describe("crm_request_human_handoff · alvo explícito × dono configurado", () => {
  const DONO = "55555555-5555-4555-8555-555555555555";

  beforeEach(() => {
    vi.mocked(triggerHandoff).mockImplementation(async (input) =>
      input.pularEntregaAoDono
        ? { triggered: true, reason: "requested_human", entrega: null }
        : {
            triggered: true,
            reason: "requested_human",
            entrega: { entregue: true, user_id: DONO, motivo: "dono_da_carteira", descartes: [] },
          },
    );
  });

  it("alvo elegível: o motor NÃO entrega ao dono e a conversa vai para o alvo", async () => {
    const state = stubState({
      attendants: [
        { user_id: AGENT_ID, capacity: 5, schedule: {} },
        { user_id: AGENT_B, capacity: 5, schedule: {} },
      ],
    });
    const result = await crmRequestHumanHandoff.handler(
      { ...baseInput, target_user_id: AGENT_B },
      makeCtx(state),
    );

    expect(vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0].pularEntregaAoDono).toBe(true);
    expect(state.rpcCalls.find((c) => c.fn === "fn_channel_routing_claim")?.args.p_user).toBe(AGENT_B);
    expect(result).toMatchObject({ assigned_to: AGENT_B, queued: false });
  });

  it("alvo inelegível: a entrega ao dono age, e o alvo não é atribuído", async () => {
    const state = stubState();
    const result = await crmRequestHumanHandoff.handler(
      { ...baseInput, target_user_id: AGENT_B },
      makeCtx(state),
    );

    expect(vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0].pularEntregaAoDono).toBe(false);
    expect(state.rpcCalls.some((c) => c.fn === "fn_channel_routing_claim")).toBe(false);
    expect(result).toMatchObject({ assigned_to: DONO, queued: false });
  });

  it("sem alvo: nada é pulado e o dono recebe", async () => {
    const state = stubState();
    const result = await crmRequestHumanHandoff.handler(baseInput, makeCtx(state));

    expect(vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0].pularEntregaAoDono).toBe(false);
    expect(result).toMatchObject({ assigned_to: DONO });
  });
});

/**
 * O CONTEXTO QUE O AGENTE EXTERNO ESCREVE, E ONDE ELE PODE MORAR.
 *
 * Antes desta entrega a tool descartava tudo menos a intenção: `reason` era
 * fixado em `"requested_human"` e o texto que o agente escreveu ia para
 * `metadata.original_reason` — que o orquestrador copia inteiro para
 * `api_audit_log.metadata`. **Nenhum papel tem GRANT de UPDATE ou DELETE nessa
 * tabela, nem `service_role`**: texto livre de fora gravado ali é texto que a
 * cascata de LGPD não consegue redigir. O destino certo é `content`, que a
 * cascata alcança.
 *
 * E o catálogo MCP promete, desta tool, "entregando um resumo do que já
 * aconteceu na conversa". Era falso: nada de resumo saía daqui. Com os campos
 * novos a promessa vira verdade — por isso o texto do catálogo se mantém.
 */
describe("crm_request_human_handoff · o contexto para quem assume", () => {
  it("aceita o que o agente já tentou e o que o cliente quer", async () => {
    const state = stubState({ allowed: [] });
    await crmRequestHumanHandoff.handler(
      {
        ...baseInput,
        o_que_tentei: [{ o_que: "consultei a política de troca", desfecho: "só vale em 7 dias" }],
        cliente_quer: "trocar depois de 20 dias",
      },
      makeCtx(state),
    );
    const chamada = vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0];
    expect(chamada?.declarado?.cliente_quer).toBe("trocar depois de 20 dias");
    expect(chamada?.declarado?.tentativas).toHaveLength(1);
  });

  it("o `reason` do agente vai para o texto do motivo, NUNCA para o audit", async () => {
    const state = stubState({ allowed: [] });
    await crmRequestHumanHandoff.handler(
      { ...baseInput, reason: "cliente muito irritado com a entrega" },
      makeCtx(state),
    );
    const chamada = vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0];
    expect(chamada?.motivoTexto).toBe("cliente muito irritado com a entrega");
    expect(
      JSON.stringify(chamada?.metadata ?? {}),
      "texto livre de fora numa tabela sem UPDATE nem DELETE para nenhum papel",
    ).not.toContain("cliente muito irritado");
    expect(chamada?.metadata).not.toHaveProperty("original_reason");
  });

  it("a origem declarada é a do agente externo — não se confunde com a nativa", async () => {
    const state = stubState({ allowed: [] });
    await crmRequestHumanHandoff.handler(baseInput, makeCtx(state));
    expect(vi.mocked(triggerHandoff).mock.calls.at(-1)?.[0].origem).toBe("mcp_externo");
  });

  it("`next_action` deixa de mandar avisar quem o orquestrador JÁ avisou", async () => {
    // O aviso ao cliente é o passo 0 de `triggerHandoff`, e acontece antes de a
    // tool responder. Repetir "avise o cliente" aqui fazia o agente mandar a
    // mesma coisa duas vezes.
    vi.mocked(triggerHandoff).mockResolvedValueOnce({
      triggered: true,
      reason: "requested_human",
      aviso: { avisado: true },
    });
    const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState({ allowed: [] })))) as {
      next_action: string;
    };
    expect(r.next_action).toContain("já foi avisado");
    expect(r.next_action).not.toMatch(/Avise o cliente/u);
  });

  it("quando o aviso NÃO saiu, a instrução muda — e não promete nada ao cliente", async () => {
    vi.mocked(triggerHandoff).mockResolvedValueOnce({
      triggered: true,
      reason: "requested_human",
      aviso: { avisado: false, porque: "na_fila_canal_fora", motivoCodigo: "na_fila_canal_fora" },
    });
    const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(stubState({ allowed: [] })))) as {
      next_action: string;
    };
    expect(r.next_action).toContain("Não foi possível avisar o cliente");
  });
});

/**
 * A POSIÇÃO NA FILA É LIDA COM A CONVERSA JÁ NA FILA.
 *
 * Dois caminhos chegam a essa leitura: o motor da passagem mandou a conversa
 * para a distribuição do canal, ou esta ferramenta a pôs na fila depois da
 * escolha de quem recebe. Nos dois, a leitura que responde com erro vai ao log,
 * com o `request_id`, e a resposta segue a de fila, com `position: null`; a
 * leitura que responde com a contagem devolve o número.
 */
describe("crm_request_human_handoff · a leitura da posição na fila", () => {
  const DETALHE = "detalhe-sentinela do teste 9a3f, linha 5";

  type RespostaDeFila = {
    handoff_recorded: boolean;
    assigned_to: string | null;
    queued: boolean;
    position: number | null;
  };

  /** Cada caminho: o nome, o preparo (devolve o estado do banco) e as funções do banco que a ferramenta chama. */
  const CAMINHOS: Array<[string, () => Partial<StubState>, string[]]> = [
    [
      "o motor da passagem mandou a conversa para a distribuição do canal",
      () => {
        vi.mocked(triggerHandoff).mockResolvedValueOnce({
          triggered: true,
          reason: "requested_human",
          entrega: { entregue: true, user_id: null, motivo: "fallback_rodizio", descartes: [] },
        });
        return {};
      },
      [],
    ],
    [
      "a ferramenta pôs a conversa na fila depois da escolha de quem recebe",
      () => ({ attendants: [] }),
      ["fn_request_channel_routing"],
    ],
  ];

  describe.each(CAMINHOS)("%s", (_caminho, preparar, funcoesChamadas) => {
    it("leitura da posição com erro: a resposta é a de fila, com position null, e a causa fica no log", async () => {
      const state = stubState({ ...preparar(), erroDaPosicao: { message: DETALHE, code: "57014" } });

      const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as RespostaDeFila;

      expect(r).toMatchObject({ handoff_recorded: true, assigned_to: null, queued: true, position: null });
      expect(JSON.stringify(r)).not.toContain(DETALHE);
      expect(state.rpcCalls.map((c) => c.fn)).toEqual(funcoesChamadas);
      expect(vi.mocked(logger.error)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith("[mcp] a ferramenta não concluiu", {
        onde: "crm_request_human_handoff.posicao",
        organization_id: ORG_ID,
        request_id: "req",
        error: DETALHE,
        code: "57014",
      });
    });

    it.each([1, 4])("CONTROLE: leitura que responde %i devolve esse número em position, sem linha de falha", async (posicao) => {
      const state = stubState({ ...preparar(), queuePositionCount: posicao });

      const r = (await crmRequestHumanHandoff.handler(baseInput, makeCtx(state))) as RespostaDeFila;

      expect(r).toMatchObject({ handoff_recorded: true, assigned_to: null, queued: true, position: posicao });
      expect(state.rpcCalls.map((c) => c.fn)).toEqual(funcoesChamadas);
      expect(vi.mocked(logger.error)).not.toHaveBeenCalled();
    });
  });
});

describe("getQueuePosition · a leitura da posição", () => {
  const ler = (estado: Partial<StubState>) =>
    getQueuePosition(makeSupabaseStub(stubState(estado)) as never, ORG_ID, null, new Date());

  it("leitura com erro: lança o erro da leitura", async () => {
    const erro = { message: "detalhe-sentinela do teste 9a3f, linha 9", code: "57014" };

    await expect(ler({ erroDaPosicao: erro })).rejects.toBe(erro);
  });

  it.each([1, 4])("CONTROLE: leitura que responde %i devolve esse número", async (posicao) => {
    await expect(ler({ queuePositionCount: posicao })).resolves.toBe(posicao);
  });
});
