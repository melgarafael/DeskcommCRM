import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { esquecerRetrato, recursoTemTrabalho } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";

import { enrollFollowupFlow } from "./enroll";
import { flowGraphSchema } from "./graph-schema";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "22222222-2222-4222-8222-222222222222";
const POINTER = "33333333-3333-4333-8333-333333333333";
const CONTACT = "44444444-4444-4444-8444-444444444444";
const VERSION = "55555555-5555-4555-8555-555555555555";

const GRAPH = flowGraphSchema.parse({
  nodes: [
    { id: "t1", type: "trigger", label: "t1", position: { x: 0, y: 0 }, config: {} },
    { id: "e1", type: "end", label: "e1", position: { x: 0, y: 0 }, config: { outcome: "exhausted" } },
  ],
  edges: [{ id: "edge1", source: "t1", target: "e1", priority: 0, condition: { type: "always" } }],
});

type Row = Record<string, unknown>;

function fakeDb(pointer: Row, agendaEsperada?: string, contato: Row = { id: CONTACT, organization_id: ORG }) {
  const tables: Record<string, Row[]> = {
    followup_flow_pointers: [pointer],
    contacts: [contato],
    followup_flow_versions: [{ id: VERSION, organization_id: ORG, graph: GRAPH }],
    followup_enrollments: [],
    ai_agents: [],
    ai_agent_versions: [],
  };
  const chamadas = { inserts: 0, rpcs: 0 };
  return {
    chamadas,
    rpc: async () => {
      chamadas.rpcs += 1;
      return { data: { organization_id: ORG, contact_id: CONTACT, conversation_id: "conv-1", service_revision: 1, demanda_id: null, demanda_revision: null, status: "open", demanda_fechada_em: null }, error: null };
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let mode: "select" | "insert" = "select";
      let payload: Row | undefined;
      let colunas: string[] | null = null;
      const b = {
        select(cols?: string) {
          if (mode === "select" && cols) colunas = cols.split(",").map((c) => c.trim());
          return b;
        },
        insert(obj: Row) {
          chamadas.inserts += 1;
          mode = "insert";
          payload = obj;
          // #5349: sem `nextEvalAt` (inscrição individual) a coluna fica de fora
          // e o default now() do banco decide; o lote manda o instante agendado.
          if (agendaEsperada) expect(obj.next_eval_at).toBe(agendaEsperada);
          else expect(obj).not.toHaveProperty("next_eval_at");
          return b;
        },
        eq(col: string, val: unknown) {
          filters.push([col, val]);
          return b;
        },
        async maybeSingle() {
          const list = tables[table]!.filter((row) => filters.every(([k, v]) => row[k] === v));
          const linha = list[0] ?? null;
          // Como o PostgREST: só volta a coluna que o select pediu.
          if (!linha || !colunas) return { data: linha, error: null };
          return { data: Object.fromEntries(colunas.map((c) => [c, linha[c]])), error: null };
        },
        async single() {
          if (mode === "insert") {
            const row = { id: randomUUID(), ...payload };
            tables[table]!.push(row);
            return { data: row, error: null };
          }
          const list = tables[table]!.filter((row) => filters.every(([k, v]) => row[k] === v));
          return { data: list[0] ?? null, error: null };
        },
      };
      return b;
    },
  };
}

describe("enrollFollowupFlow", () => {
  it("inscreve contato em fluxo ativo publicado", async () => {
    const db = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
    });
    const result = await enrollFollowupFlow(db as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r1",
    });
    expect(result.ok).toBe(true);
  });

  it("versão esperada: entra quando é a publicada, e recusa sem gravar nem abrir atendimento quando é outra", async () => {
    const db = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    const inscrever = (versaoEsperada: string) =>
      enrollFollowupFlow(db as never, { organizationId: ORG, pointerId: POINTER, contactId: CONTACT, actorUserId: null, requestId: "r1", versaoEsperada });
    expect(await inscrever(randomUUID())).toMatchObject({ ok: false, code: "flow_version_changed", status: 409 });
    expect(db.chamadas).toEqual({ inserts: 0, rpcs: 0 });
    expect((await inscrever(VERSION)).ok).toBe(true);
  });

  it("recusa fluxo que não está publicado", async () => {
    const db = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "draft",
      active_version_id: null,
    });
    const result = await enrollFollowupFlow(db as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("flow_not_active");
  });

  it("inscrição invalida o retrato do piso ocioso — quem inscreve espera o fluxo começar agora (#3694)", async () => {
    // O cron do follow-up pula o tick quando não há inscrição vencida, e o
    // retrato vale 30 s. Se a inscrição não avisasse, o contato recém-inscrito
    // ficaria parado no nó trigger até a janela vencer.
    esquecerRetrato();
    let leituras = 0;
    const db = {
      query: () => {
        leituras += 1;
        return Promise.resolve({ rows: [{ followup: false }], rowCount: 1 });
      },
    } as never;

    // Primeira leitura: instalação sem inscrição vencida.
    expect(await recursoTemTrabalho("followup", 0, db)).toBe(false);
    expect(leituras).toBe(1);

    const supabase = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
    });
    const result = await enrollFollowupFlow(supabase as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r1",
    });
    expect(result.ok).toBe(true);

    // Mesma janela: sem a invalidação, a leitura seria servida pelo retrato de
    // antes da inscrição (uma ida ao banco, não duas).
    await recursoTemTrabalho("followup", 1, db);
    expect(leituras).toBe(2);
    esquecerRetrato();
  });

  it("recusa roteiro de atendimento — ele começa na conversa, não por inscrição", async () => {
    const db = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
      surface: "atendimento",
    });
    const result = await enrollFollowupFlow(db as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r1",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("flow_not_enrollable");
  });

  it("#3923 — instalação SEM canal pareado devolve erro tratado, não uma exceção crua", async () => {
    // `fn_service_begin` levanta `service_channel_not_found` (P0002) quando a
    // organização não tem sessão de canal. Antes, o `throw` de
    // `beginServiceAtOrigin` subia até a rota e virava 500 SEM CORPO.
    const base = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
    });
    const semCanal = {
      ...base,
      rpc: async () => ({
        data: null,
        error: { code: "P0002", message: "service_channel_not_found" },
      }),
    };

    const result = await enrollFollowupFlow(semCanal as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r-3923",
    });

    // 409: o corpo do pedido está correto; quem não está pronto é a instalação.
    expect(result).toMatchObject({
      ok: false,
      code: "service_channel_not_found",
      status: 409,
    });
    if (!result.ok) expect(result.message).toMatch(/conecte um número/i);
  });

  it("leitura do fluxo que não responde: a mensagem diz o que fazer, e a causa fica no log com o request_id", async () => {
    const detalhe = "detalhe-sentinela do teste 8a1c, linha 3";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const leitura = {
      select: () => leitura,
      eq: () => leitura,
      maybeSingle: async () => ({ data: null, error: { message: detalhe, code: "57014" } }),
    };

    const result = await enrollFollowupFlow({ from: () => leitura } as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-inscricao",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).toContain("req-inscricao");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({
        onde: "followup_flow_pointers",
        organization_id: ORG,
        request_id: "req-inscricao",
        error: detalhe,
        code: "57014",
      }),
    );
    noLog.mockRestore();
  });

  it("#3923 — OUTRO erro do banco continua propagando (a régua é da mensagem, não do P0002)", async () => {
    // `P0002` é o `no_data_found` genérico do Postgres: se a correção olhasse
    // só o código, qualquer "não achei a linha" viraria "conecte um número".
    const base = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
    });
    const outroErro = {
      ...base,
      rpc: async () => ({
        data: null,
        error: { code: "P0002", message: "parcela_nao_encontrada" },
      }),
    };

    await expect(
      enrollFollowupFlow(outroErro as never, {
        organizationId: ORG,
        pointerId: POINTER,
        contactId: CONTACT,
        actorUserId: null,
        requestId: "r-3923",
      }),
    ).rejects.toMatchObject({ message: "parcela_nao_encontrada" });
  });

  /** O banco de sempre, com a gravação da inscrição respondendo o erro dado. */
  function comGravacaoRecusada(erro: { message: string; code: string }) {
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    return {
      ...base,
      from: (table: string) => {
        const b = base.from(table);
        if (table !== "followup_enrollments") return b;
        return { ...b, insert: () => ({ select: () => ({ single: async () => ({ data: null, error: erro }) }) }) };
      },
    };
  }

  it.each(["23514", "P0001"])("gravação recusada por regra de dados (SQLSTATE %s): a mensagem não manda tentar de novo, e a causa fica no log", async (code) => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 5";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});

    const result = await enrollFollowupFlow(comGravacaoRecusada({ message: detalhe, code }) as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-regra",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("regra de dados");
      expect(result.message).not.toMatch(/tente de novo/i);
      expect(result.message).toContain("req-regra");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({ onde: "followup_enrollments", request_id: "req-regra", error: detalhe, code }),
    );
    noLog.mockRestore();
  });

  it("CONTROLE: gravação que não respondeu segue mandando tentar de novo", async () => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 6";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});

    const result = await enrollFollowupFlow(comGravacaoRecusada({ message: detalhe, code: "57014" }) as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-instavel",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).not.toContain("regra de dados");
      expect(result.message).not.toContain(detalhe);
    }
    noLog.mockRestore();
  });

  it("abertura do atendimento que não respondeu: sai como falha interna, com o que fazer, e a causa fica no log", async () => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 7";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    const semResposta = { ...base, rpc: async () => ({ data: null, error: { code: "57014", message: detalhe } }) };

    const result = await enrollFollowupFlow(semResposta as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-atendimento",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).toContain("req-atendimento");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({ onde: "atendimento", request_id: "req-atendimento", error: detalhe, code: "57014" }),
    );
    noLog.mockRestore();
  });

  it("#3923 — a recusa com nome lançada como `Error` na abertura do atendimento segue propagando, a mesma que foi lançada", async () => {
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    const recusa = new StaleServiceBoundaryError();

    await expect(
      enrollFollowupFlow(base as never, {
        organizationId: ORG,
        resolveServiceBoundary: async () => {
          throw recusa;
        },
        pointerId: POINTER,
        contactId: CONTACT,
        actorUserId: null,
        requestId: "r-recusa",
      }),
    ).rejects.toBe(recusa);
  });

  it("abertura do atendimento que lança `Error` sem nome de recusa: sai como falha interna, com o que fazer, e a causa fica no log", async () => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 10";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });

    const result = await enrollFollowupFlow(base as never, {
      organizationId: ORG,
      resolveServiceBoundary: async () => {
        throw new Error(detalhe);
      },
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-erro",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).toContain("req-erro");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({ onde: "atendimento", request_id: "req-erro", error: detalhe }),
    );
    noLog.mockRestore();
  });

  it("leitura do assistente do fluxo que não respondeu: sai como falha interna, com o que fazer, e a causa fica no log", async () => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 8";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    const leitura = {
      select: () => leitura,
      eq: () => leitura,
      then: (ok: (v: unknown) => unknown) =>
        Promise.resolve({ data: null, error: { message: detalhe, code: "57014" } }).then(ok),
    };
    const semResposta = {
      ...base,
      from: (table: string) => (table === "ai_agent_versions" ? leitura : base.from(table)),
    };

    const result = await enrollFollowupFlow(semResposta as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-assistente",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).toContain("req-assistente");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({
        onde: "agente_do_fluxo",
        request_id: "req-assistente",
        error: expect.stringContaining(detalhe),
      }),
    );
    noLog.mockRestore();
  });

  it("leitura do negócio do atendimento que não respondeu: sai como falha interna, com o que fazer, e a causa fica no log", async () => {
    const detalhe = "detalhe-sentinela do teste 2e7f, linha 9";
    const noLog = vi.spyOn(logger, "error").mockImplementation(() => {});
    const base = fakeDb({ id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION });
    const leitura = {
      select: () => leitura,
      eq: () => leitura,
      maybeSingle: async () => ({ data: null, error: { message: detalhe, code: "57014" } }),
    };
    const semResposta = {
      ...base,
      // O atendimento aberto já tem demanda: é dela que a inscrição lê o negócio.
      rpc: async () => ({
        data: {
          organization_id: ORG,
          contact_id: CONTACT,
          conversation_id: "conv-1",
          service_revision: 1,
          demanda_id: "demanda-1",
          demanda_revision: 1,
          status: "open",
          demanda_fechada_em: null,
        },
        error: null,
      }),
      from: (table: string) => (table === "demandas" ? leitura : base.from(table)),
    };

    const result = await enrollFollowupFlow(semResposta as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "req-negocio",
    });

    expect(result).toMatchObject({ ok: false, code: "internal_error", status: 500 });
    if (!result.ok) {
      expect(result.message).toContain("Tente de novo");
      expect(result.message).toContain("req-negocio");
      expect(result.message).not.toContain(detalhe);
    }
    expect(noLog).toHaveBeenCalledWith(
      "[followup/enroll] a inscrição não concluiu",
      expect.objectContaining({
        onde: "demandas",
        request_id: "req-negocio",
        error: expect.stringContaining(detalhe),
      }),
    );
    noLog.mockRestore();
  });

  it("#5349 — individual continua imediata; só o lote manda next_eval_at agendado", async () => {
    // A inscrição individual não pode mudar: quem está com o cliente na tela
    // espera o fluxo começar agora. O agendamento é exclusivo do lote.
    const imediata = fakeDb({
      id: POINTER,
      organization_id: ORG,
      status: "active",
      active_version_id: VERSION,
    });
    const semAgenda = await enrollFollowupFlow(imediata as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r-individual",
    });
    expect(semAgenda.ok).toBe(true);

    const inicio = new Date("2026-03-11T13:00:00.000Z");
    const agendada = fakeDb(
      { id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION },
      inicio.toISOString(),
    );
    const comAgenda = await enrollFollowupFlow(agendada as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r-lote",
      nextEvalAt: inicio,
    });
    expect(comAgenda.ok).toBe(true);
    if (comAgenda.ok) expect(comAgenda.enrollment.next_eval_at).toBe(inicio.toISOString());
  });

  const FLUXO_ATIVO = { id: POINTER, organization_id: ORG, status: "active", active_version_id: VERSION };

  it("contato que bloqueou o atendimento: recusa com o motivo, sem abrir atendimento nem gravar inscrição", async () => {
    const db = fakeDb(FLUXO_ATIVO, undefined, { id: CONTACT, organization_id: ORG, is_blocked: true });
    const result = await enrollFollowupFlow(db as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r-bloqueado",
    });
    expect(result).toEqual({
      ok: false,
      code: "contact_blocked",
      message: "Contato bloqueou o atendimento.",
      status: 422,
    });
    expect(db.chamadas.inserts).toBe(0);
    expect(db.chamadas.rpcs).toBe(0);
  });

  it("contato livre (is_blocked false) inscreve como antes", async () => {
    const db = fakeDb(FLUXO_ATIVO, undefined, { id: CONTACT, organization_id: ORG, is_blocked: false });
    const result = await enrollFollowupFlow(db as never, {
      organizationId: ORG,
      pointerId: POINTER,
      contactId: CONTACT,
      actorUserId: null,
      requestId: "r-livre",
    });
    expect(result.ok).toBe(true);
    expect(db.chamadas.inserts).toBe(1);
  });
});
