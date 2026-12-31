import { beforeEach, describe, expect, it, vi } from "vitest";

import type pg from "pg";

import { analisaConversaDaEquipe, varreConversasDaEquipe } from "./nota-da-mao-da-equipe";

/**
 * O teto diário do contrato (#5348): a rotina lê até 100 conversas por empresa
 * por dia. O teste usa o número literal para que, no head sem o teto, o arquivo
 * ainda carregue e falhe pelo COMPORTAMENTO, não por import ausente.
 */
const TETO_DIARIO_DE_LEITURAS = 100;

/**
 * O TESTE DA NOTA NA MÃO DA EQUIPE (#5348).
 *
 * Três coisas precisam ser verdade, e cada uma tem teste próprio:
 *  1. conversa tocada pela equipe, sem turno de IA, GRAVA checkpoint e NOTA;
 *  2. conversa que a IA conduziu NÃO duplica checkpoint (e nem chama modelo);
 *  3. duas passadas sobre o mesmo trecho gravam UMA linha — e a corrida com um
 *     turno de IA que fecha no meio do caminho é descartada, não duplicada.
 *
 * O cálculo da nota é mockado em `@/lib/leads/score-writer` DE PROPÓSITO: o que
 * este teste prova não é a fórmula (ela tem teste próprio), é que este caminho
 * chama a MESMA função do resto do produto em vez de inventar um score paralelo.
 */

const mocks = vi.hoisted(() => ({
  runModelCall: vi.fn(),
  insertCheckpoint: vi.fn(),
  applyLeadStateUpdate: vi.fn(),
  recalculaScoreDoLead: vi.fn(),
}));

vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ runModelCall: mocks.runModelCall }));
vi.mock("@/lib/agent-engine/agent/abertura/checkpoint", () => ({
  insertCheckpoint: mocks.insertCheckpoint,
}));
vi.mock("@/lib/agent-engine/agent/lead-state", () => ({
  applyLeadStateUpdate: mocks.applyLeadStateUpdate,
}));
vi.mock("@/lib/leads/score-writer", () => ({ recalculaScoreDoLead: mocks.recalculaScoreDoLead }));

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const NEGOCIO = "66666666-6666-4666-8666-666666666666";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

interface MensagemFalsa {
  id: string;
  direction: "inbound" | "outbound";
  sent_via: string;
  sent_at: string;
  body: string;
}

/** As três mensagens do relato da issue: renda, tabela e visita. */
const CONVERSA_DA_EQUIPE: MensagemFalsa[] = [
  { id: M1, direction: "inbound", sent_via: "external_device", sent_at: "2026-11-20T11:00:00Z", body: "Bom dia, quanto custa o plano?" },
  { id: M2, direction: "outbound", sent_via: "external_device", sent_at: "2026-11-20T11:05:00Z", body: "Bom dia! Renda de 8 mil fecha a tabela de 500 cadeiras." },
  { id: M3, direction: "inbound", sent_via: "external_device", sent_at: "2026-11-20T11:20:00Z", body: "Fechou, quero visitar a loja amanhã." },
];

/** Conversa em que a IA respondeu: a última outbound é dela. */
const CONVERSA_DA_IA: MensagemFalsa[] = [
  { id: M1, direction: "inbound", sent_via: "external_device", sent_at: "2026-11-20T10:00:00Z", body: "Quanto custa?" },
  { id: M2, direction: "outbound", sent_via: "ai", sent_at: "2026-11-20T10:01:00Z", body: "Custa 8 mil, quer a tabela?" },
];

interface OpcoesDoBanco {
  mensagens?: MensagemFalsa[];
  /** Checkpoints já gravados, do mais antigo ao mais novo. */
  checkpoints?: Array<{ created_at: string }>;
  /** Checkpoint que o turno da IA grava NO MEIO da análise (a corrida). */
  checkpointNaCorrida?: { created_at: string } | null;
  candidatas?: Array<{ contact_id: string }>;
  leads?: Array<Record<string, unknown>>;
  /** O que `fn_historico_analise_motivo_para_pular` responde antes da análise. */
  motivoAntes?: string | null;
  /** O que ela responde DENTRO da transação (o contato pediu para sair no meio). */
  motivoNaEscrita?: string | null;
  /** Chamadas de IA já registradas em `llm_calls` (a conta do teto diário). */
  chamadas?: Array<{ created_at: string; purpose?: string }>;
}

/**
 * Banco de mentira com ESTADO: `insertCheckpoint` empurra a linha nova para a
 * mesma lista que a leitura consulta, que é o que permite provar a
 * idempotência da segunda passada de verdade (e não por contagem de chamadas).
 */
function banco(opcoes: OpcoesDoBanco = {}) {
  const estado = {
    checkpoints: [...(opcoes.checkpoints ?? [])],
    mensagens: opcoes.mensagens ?? CONVERSA_DA_EQUIPE,
    candidatas: opcoes.candidatas ?? [{ contact_id: CONTATO }],
    chamadas: [...(opcoes.chamadas ?? [])],
    leads: opcoes.leads ?? [
      {
        id: NEGOCIO,
        organization_id: ORG,
        pipeline_id: "88888888-8888-4888-8888-888888888888",
        status: "open",
        last_activity_at: "2026-11-20T11:20:00Z",
        created_at: "2026-11-01T00:00:00Z",
      },
    ],
  };
  const responder = (sql: string, motivo: string | null, params?: unknown[]) => {
    if (sql.includes("as motivo")) return { rows: [{ motivo }] };
    if (sql.includes("from llm_calls")) {
      const desde =
        typeof params?.[1] === "string" ? new Date(params[1]).getTime() : Number.NEGATIVE_INFINITY;
      const leituras = estado.chamadas.filter(
        (c) =>
          (c.purpose ?? "nota_da_equipe") === "nota_da_equipe" &&
          new Date(c.created_at).getTime() >= desde,
      ).length;
      return { rows: [{ leituras }] };
    }
    if (sql.includes("from messages m")) {
      const limite = typeof params?.[2] === "number" ? params[2] : estado.candidatas.length;
      return { rows: estado.candidatas.slice(0, limite) };
    }
    if (sql.includes("from messages")) return { rows: estado.mensagens };
    if (sql.includes("from lead_checkpoints")) {
      const ultimo = estado.checkpoints.at(-1);
      return { rows: ultimo ? [ultimo] : [] };
    }
    if (sql.includes("from crm_leads")) return { rows: estado.leads };
    return { rows: [] };
  };
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql === "begin" || sql === "commit" || sql === "rollback") return { rows: [] };
      if (sql.includes("pg_advisory_xact_lock")) {
        if (opcoes.checkpointNaCorrida) estado.checkpoints.push(opcoes.checkpointNaCorrida);
        return { rows: [] };
      }
      return responder(sql, opcoes.motivoNaEscrita ?? null, params);
    }),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql === "begin" || sql === "commit" || sql === "rollback") return { rows: [] };
      return responder(sql, opcoes.motivoAntes ?? null, params);
    }),
    connect: vi.fn(async () => client),
  };
  return { pool: pool as unknown as pg.Pool, consultas: pool.query, client, estado };
}

function dependencias() {
  return {
    llmCfg: {} as never,
    registry: undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runModelCall.mockResolvedValue({
    result: {
      text: JSON.stringify({
        commitments: ["Enviar tabela de 500 cadeiras"],
        objections: [],
        next_action: "Confirmar a visita de amanhã",
        rolling_summary: "Cliente com renda de 8 mil quer visitar a loja.",
        qualification: { budget: "8 mil", authority: null, need: "500 cadeiras", timeline: "amanhã" },
        evidence_message_ids: [M1, M3],
      }),
    },
  });
  mocks.applyLeadStateUpdate.mockResolvedValue({ ok: true });
  mocks.recalculaScoreDoLead.mockResolvedValue({ leadId: NEGOCIO, gravou: true });
  // A linha nova nasce com `now()` — mais nova que qualquer mensagem analisada.
  mocks.insertCheckpoint.mockImplementation(async (_db: unknown, _entrada: unknown) => undefined);
});

describe("nota da equipe nas conversas sem turno de IA (#5348)", () => {
  it("conversa conduzida pela equipe grava checkpoint e chama o cálculo existente da nota", async () => {
    const { pool, client } = banco();

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r).toMatchObject({ analisou: true, gravouCheckpoint: true, recalculouNota: true });
    expect(mocks.runModelCall).toHaveBeenCalledWith(
      pool,
      expect.anything(),
      expect.objectContaining({ tenantId: ORG, leadId: CONTATO, purpose: "nota_da_equipe" }),
      expect.anything(),
    );
    expect(mocks.insertCheckpoint).toHaveBeenCalledTimes(1);
    expect(mocks.insertCheckpoint).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        tenantId: ORG,
        leadId: CONTATO,
        jobId: null,
        content: expect.objectContaining({
          commitments: ["Enviar tabela de 500 cadeiras"],
          rolling_summary: "Cliente com renda de 8 mil quer visitar a loja.",
        }),
      }),
    );
    // O BANT vai para o `lead_state`, que é de onde a fórmula lê a qualificação.
    expect(mocks.applyLeadStateUpdate).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ tenantId: ORG, leadId: CONTATO }),
      {
        qualification: { budget: "8 mil", need: "500 cadeiras", timeline: "amanhã" },
        next_action: "Confirmar a visita de amanhã",
      },
    );
    // A MESMA régua de nota do turno da IA — nunca um score paralelo.
    expect(mocks.recalculaScoreDoLead).toHaveBeenCalledWith(client, ORG, NEGOCIO);
  });

  it("conversa que a IA conduziu não duplica checkpoint nem gasta chamada de modelo", async () => {
    const { pool } = banco({
      mensagens: CONVERSA_DA_IA,
      checkpoints: [{ created_at: "2026-11-20T10:02:00Z" }],
    });

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r).toMatchObject({ analisou: false, gravouCheckpoint: false, motivo: "sem_mensagem_nova" });
    expect(mocks.runModelCall).not.toHaveBeenCalled();
    expect(mocks.insertCheckpoint).not.toHaveBeenCalled();
    expect(mocks.recalculaScoreDoLead).not.toHaveBeenCalled();
  });

  it("conversa da equipe com resposta só da IA não é analisada por este caminho", async () => {
    const { pool } = banco({ mensagens: CONVERSA_DA_IA });

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r.motivo).toBe("sem_fala_da_equipe");
    expect(mocks.insertCheckpoint).not.toHaveBeenCalled();
  });

  it("duas passadas sobre o mesmo trecho gravam UM checkpoint e UMA nota", async () => {
    const { pool, estado } = banco();
    mocks.insertCheckpoint.mockImplementation(async () => {
      estado.checkpoints.push({ created_at: "2026-11-20T11:50:00Z" });
    });

    const primeira = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });
    const segunda = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(primeira.gravouCheckpoint).toBe(true);
    expect(segunda.motivo).toBe("sem_mensagem_nova");
    expect(mocks.insertCheckpoint).toHaveBeenCalledTimes(1);
    expect(mocks.recalculaScoreDoLead).toHaveBeenCalledTimes(1);
  });

  it("checkpoint da IA que chega durante a análise descarta a gravação em vez de duplicar", async () => {
    const { pool, client } = banco({
      // O turno da IA fecha DEPOIS da última mensagem lida, enquanto o modelo
      // desta passada ainda respondia.
      checkpointNaCorrida: { created_at: "2026-11-20T11:30:00Z" },
    });

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r).toMatchObject({ analisou: false, motivo: "checkpoint_da_ia_chegou" });
    expect(mocks.insertCheckpoint).not.toHaveBeenCalled();
    expect(mocks.recalculaScoreDoLead).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith("rollback");
    expect(client.query).not.toHaveBeenCalledWith("commit");
  });

  it("contato que recusou IA não é lido, não gasta modelo e não ganha nota", async () => {
    const { pool } = banco({ motivoAntes: "recusou_ia" });

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r).toMatchObject({ analisou: false, gravouCheckpoint: false, motivo: "recusou_ia" });
    expect(pool.query).not.toHaveBeenCalledWith(expect.stringContaining("from messages"), expect.anything());
    expect(mocks.runModelCall).not.toHaveBeenCalled();
    expect(mocks.insertCheckpoint).not.toHaveBeenCalled();
    expect(mocks.recalculaScoreDoLead).not.toHaveBeenCalled();
  });

  it("recusa que chega durante a análise descarta o resultado em vez de gravar", async () => {
    const { pool, client } = banco({ motivoNaEscrita: "recusou_ia" });

    const r = await analisaConversaDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      contactId: CONTATO,
    });

    expect(r).toMatchObject({ analisou: false, gravouCheckpoint: false, motivo: "recusou_ia" });
    // A guarda que pegou foi a de DENTRO da transação: o modelo já tinha lido.
    expect(mocks.runModelCall).toHaveBeenCalledTimes(1);
    expect(mocks.insertCheckpoint).not.toHaveBeenCalled();
    expect(mocks.applyLeadStateUpdate).not.toHaveBeenCalled();
    expect(mocks.recalculaScoreDoLead).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith("rollback");
    expect(client.query).not.toHaveBeenCalledWith("commit");
  });

  it("a lista de candidatas tira quem recusou IA antes do teto", async () => {
    const { pool, consultas } = banco();

    await varreConversasDaEquipe(pool, dependencias() as never, { organizationId: ORG });

    const sqlDasCandidatas = consultas.mock.calls
      .map(([sql]) => sql)
      .find((sql) => sql.includes("from messages m"));
    expect(sqlDasCandidatas).toMatch(/fn_historico_analise_motivo_para_pular\(\$1, m\.contact_id, null::uuid\) is null/);
  });

  it("a varredura conta a conversa que falhou em vez de sumir com ela", async () => {
    const { pool } = banco({
      candidatas: [{ contact_id: CONTATO }, { contact_id: M1 }],
    });
    mocks.runModelCall
      .mockResolvedValueOnce({
        result: {
          text: JSON.stringify({
            commitments: [],
            objections: [],
            next_action: "Confirmar visita",
            rolling_summary: "Cliente quer visitar.",
            qualification: { budget: null, authority: null, need: null, timeline: null },
            evidence_message_ids: [M1],
          }),
        },
      })
      .mockRejectedValueOnce(new Error("fornecedor fora"));

    const r = await varreConversasDaEquipe(pool, dependencias() as never, { organizationId: ORG });

    expect(r).toMatchObject({ conversas: 2, analisadas: 1, falhas: 1, checkpoints: 1 });
  });

  it("teto diário: com o teto de leituras já atingido hoje, a rotina não chama o modelo", async () => {
    const agora = new Date("2026-12-15T15:00:00-03:00");
    const chamadas = Array.from({ length: TETO_DIARIO_DE_LEITURAS }, (_, i) => ({
      created_at: new Date(agora.getTime() - i * 1000).toISOString(),
    }));
    const { pool, consultas } = banco({ chamadas });

    const r = await varreConversasDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      agora,
      fuso: "America/Sao_Paulo",
    });

    expect(r).toEqual({ conversas: 0, analisadas: 0, checkpoints: 0, notas: 0, puladas: 0, falhas: 0 });
    expect(mocks.runModelCall).not.toHaveBeenCalled();
    expect(consultas.mock.calls.some(([sql]) => String(sql).includes("from messages m"))).toBe(false);
  });

  it("teto diário: no limite, a empresa lê o que cabe e a leitura N+1 não acontece", async () => {
    const agora = new Date("2026-12-15T15:00:00-03:00");
    const chamadas = Array.from({ length: TETO_DIARIO_DE_LEITURAS - 1 }, (_, i) => ({
      created_at: new Date(agora.getTime() - i * 1000).toISOString(),
    }));
    const { pool, consultas } = banco({
      chamadas,
      candidatas: [{ contact_id: CONTATO }, { contact_id: M1 }],
    });

    const r = await varreConversasDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      agora,
      fuso: "America/Sao_Paulo",
    });

    expect(r).toMatchObject({ conversas: 1, analisadas: 1, falhas: 0 });
    expect(mocks.runModelCall).toHaveBeenCalledTimes(1);
    const chamadaDasCandidatas = consultas.mock.calls.find(([sql]) => String(sql).includes("from messages m"));
    expect(chamadaDasCandidatas?.[1]?.[2]).toBe(1);
  });

  it("teto diário: na virada do dia local da empresa, o dia anterior não conta e a rotina recomeça", async () => {
    const agora = new Date("2026-12-15T15:00:00-03:00");
    // 22:30 de ontem em São Paulo = 01:30Z de hoje: depois da meia-noite UTC,
    // antes da meia-noite LOCAL. Só a conta no fuso da empresa enxerga outro dia.
    const ontemTarde = new Date("2026-12-14T22:30:00-03:00");
    const chamadas = Array.from({ length: TETO_DIARIO_DE_LEITURAS }, (_, i) => ({
      created_at: new Date(ontemTarde.getTime() - i * 1000).toISOString(),
    }));
    const { pool } = banco({ chamadas });

    const r = await varreConversasDaEquipe(pool, dependencias() as never, {
      organizationId: ORG,
      agora,
      fuso: "America/Sao_Paulo",
    });

    expect(r).toMatchObject({ conversas: 1, analisadas: 1 });
    expect(mocks.runModelCall).toHaveBeenCalledTimes(1);
  });

  it("a fila de candidatas só traz conversa com resposta de texto do cliente depois do checkpoint", async () => {
    const { pool, consultas } = banco();

    await varreConversasDaEquipe(pool, dependencias() as never, { organizationId: ORG });

    const sqlDasCandidatas = consultas.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes("from messages m"));
    // Sem resposta nova do cliente, a conversa pulada por "sem resposta do
    // cliente" ficaria ocupando vaga do teto em toda passada (pulo não grava
    // checkpoint). A subconsulta só a devolve quando existe inbound de texto.
    expect(sqlDasCandidatas).toMatch(/exists\s*\(\s*select 1\s+from messages r/i);
    expect(sqlDasCandidatas).toMatch(/r\.direction = 'inbound'/);
    expect(sqlDasCandidatas).toMatch(/r\.sent_at >/);
    expect(sqlDasCandidatas).toMatch(/m\.type not in \('reaction', 'system'\)/);
  });
});
