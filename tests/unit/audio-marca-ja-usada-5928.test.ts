import { describe, expect, it, vi } from "vitest";

/**
 * #5928 — a marca `resposta_sem_texto` que JÁ FOI USADA não reemite resposta.
 *
 * A reprodução de ponta a ponta (corrida entre a marca e a leitura) mora em
 * `tests/invariants/audio-transcrito-entre-marca-e-leitura.test.ts` e roda em
 * Postgres real. Este arquivo é a régua BARATA dos três estados da marca, com
 * dublê de admin: o que a reação do worker decide em cada um, e o que ela
 * escreve (ou deixa de escrever) no `metadata`.
 *
 *   1. `texto_usado_em` gravado  → o turno original respondeu COM a transcrição:
 *      nada é reemitido, nada é escrito.
 *   2. marca vencida (24 h)      → nada é reemitido e a marca é FECHADA com o
 *      motivo declarado, para não ficar "eterna" e para o log dizer por quê.
 *   3. marca aberta e sem uso    → reemite UMA vez, e a segunda conclusão da
 *      mesma derivação lê `resolvido_em` e não reemite de novo.
 */

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/escalacao/retomada", () => ({
  devolverAtendimentoAoAgente: vi.fn(async () => ({ ok: true })),
}));

import type { ConversaEmHandoff } from "@/lib/escalacao/handoff-tecnico";
import {
  CHAVE_DA_RESPOSTA_SEM_TEXTO,
  MOTIVO_DA_EXPIRACAO,
  MOTIVO_DO_TEXTO_USADO,
  MOTIVO_DO_TURNO_TARDIO,
  TETO_DA_MARCA_DE_RESPOSTA_SEM_TEXTO_MS,
  decidirReacaoAposDerivacao,
  marcarTextoUsadoNaRespostaSemTexto,
  reagirAConclusaoDeDerivacao,
} from "@/lib/escalacao/handoff-tecnico";

const MARCADO_EM = "2026-12-10T12:00:00.000Z";
const AGORA = new Date("2026-12-10T12:30:00.000Z");

function conversa(over: Record<string, unknown> = {}): ConversaEmHandoff {
  return {
    id: "conv1",
    organization_id: "org1",
    contact_id: "cont1",
    channel_session_id: "sess1",
    status: "open",
    bot_silenced_until: null,
    last_handoff_reason: null,
    assigned_to_user_id: null,
    assignee_kind: null,
    metadata: {},
    ...over,
  } as ConversaEmHandoff;
}

function marcaSemTexto(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [CHAVE_DA_RESPOSTA_SEM_TEXTO]: {
      message_id: "msg1",
      job_id: "job-antigo",
      marcado_em: MARCADO_EM,
      ...over,
    },
  };
}

describe("decisão de reemissão (#5928)", () => {
  it("marca com `texto_usado_em` NÃO reemite — o turno original já respondeu com a transcrição", () => {
    expect(
      decidirReacaoAposDerivacao({
        conversa: conversa({
          metadata: marcaSemTexto({ texto_usado_em: "2026-12-10T12:01:00.000Z" }),
        }),
        messageId: "msg1",
        agora: AGORA,
      }),
    ).toEqual({ acao: "nada", porque: "texto_ja_usado_no_turno" });
  });

  it("o uso do texto vem ANTES de `resolvido_em` no motivo — o log diz o fato, não a higiene", () => {
    expect(
      decidirReacaoAposDerivacao({
        conversa: conversa({
          metadata: marcaSemTexto({
            texto_usado_em: "2026-12-10T12:01:00.000Z",
            resolvido_em: "2026-12-10T12:01:00.000Z",
          }),
        }),
        messageId: "msg1",
        agora: AGORA,
      }),
    ).toEqual({ acao: "nada", porque: "texto_ja_usado_no_turno" });
  });

  it("marca vencida NÃO reemite — 24 h depois o áudio não vira resposta de hoje", () => {
    const vencida = new Date(
      new Date(MARCADO_EM).getTime() + TETO_DA_MARCA_DE_RESPOSTA_SEM_TEXTO_MS + 1000,
    );
    expect(
      decidirReacaoAposDerivacao({
        conversa: conversa({ metadata: marcaSemTexto() }),
        messageId: "msg1",
        agora: vencida,
      }),
    ).toEqual({ acao: "nada", porque: "marca_expirada" });
  });

  it("marca aberta e sem uso reemite — o turno tardio tem de acontecer", () => {
    expect(
      decidirReacaoAposDerivacao({
        conversa: conversa({ metadata: marcaSemTexto() }),
        messageId: "msg1",
        agora: AGORA,
      }),
    ).toEqual({ acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO });
  });
});

/** Admin do Supabase de mentira: registra escritas e respostas por tabela. */
function adminFalso(estado: {
  conversa: unknown;
  /** o que a RELEITURA de `select('metadata')` devolve (o turno pode ter anotado nesse meio-tempo) */
  metadataNaReleitura?: Record<string, unknown>;
}) {
  const escritas: Array<{ tabela: string; patch: Record<string, unknown> }> = [];
  const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];

  const construtor = (tabela: string, resolver: (chamadas: Array<[string, unknown[]]>) => unknown) => {
    const chamadas: Array<[string, unknown[]]> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cadeia: any = new Proxy(
      {},
      {
        get(_alvo, prop) {
          if (prop === "then") {
            return (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
              Promise.resolve(resolver(chamadas)).then(ok, erro);
          }
          return (...args: unknown[]) => {
            if (prop === "update") escritas.push({ tabela, patch: args[0] as Record<string, unknown> });
            chamadas.push([String(prop), args]);
            return cadeia;
          };
        },
      },
    );
    return cadeia;
  };

  return {
    escritas,
    rpcs,
    from(tabela: string) {
      if (tabela === "conversations") {
        return construtor(tabela, (chamadas) => {
          const soMetadata = chamadas.some(([metodo, args]) => metodo === "select" && args[0] === "metadata");
          if (soMetadata && estado.metadataNaReleitura) {
            return { data: { metadata: estado.metadataNaReleitura }, error: null };
          }
          return { data: estado.conversa, error: null };
        });
      }
      // messages: resposta humana (`in sent_via`), o áudio (`select created_at`)
      // e as inbound mais novas (`select id`).
      return construtor(tabela, (chamadas) => {
        if (chamadas.some(([metodo]) => metodo === "in")) return { data: [], error: null };
        if (chamadas.some(([metodo, args]) => metodo === "select" && args[0] === "created_at"))
          return { data: { created_at: MARCADO_EM }, error: null };
        return { data: [], error: null };
      });
    },
    rpc(nome: string, args: Record<string, unknown>) {
      rpcs.push({ nome, args });
      return Promise.resolve({ data: null, error: null });
    },
  };
}

function marcaEscrita(admin: ReturnType<typeof adminFalso>): Record<string, unknown> {
  const patch = admin.escritas.find((e) => e.tabela === "conversations");
  expect(patch).toBeDefined();
  return (patch!.patch.metadata as Record<string, unknown>)[CHAVE_DA_RESPOSTA_SEM_TEXTO] as Record<
    string,
    unknown
  >;
}

describe("reação do worker sobre a marca (#5928)", () => {
  it("marca com `texto_usado_em` não reemite e não escreve nada", async () => {
    const admin = adminFalso({
      conversa: conversa({
        metadata: marcaSemTexto({ texto_usado_em: "2026-12-10T12:01:00.000Z" }),
      }),
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: AGORA,
    });

    expect(decisao).toEqual({ acao: "nada", porque: "texto_ja_usado_no_turno" });
    expect(admin.rpcs).toHaveLength(0);
    expect(admin.escritas).toHaveLength(0);
  });

  it("marca vencida não reemite e REGISTRA o motivo do fechamento", async () => {
    const admin = adminFalso({ conversa: conversa({ metadata: marcaSemTexto() }) });
    const agora = new Date(
      new Date(MARCADO_EM).getTime() + TETO_DA_MARCA_DE_RESPOSTA_SEM_TEXTO_MS + 60_000,
    );

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora,
    });

    expect(decisao).toEqual({ acao: "nada", porque: "marca_expirada" });
    expect(admin.rpcs).toHaveLength(0);
    const escrita = marcaEscrita(admin);
    expect(escrita.motivo_do_fechamento).toBe(MOTIVO_DA_EXPIRACAO);
    expect(escrita.resolvido_em).toBe(agora.toISOString());
  });

  it("marca aberta e sem uso reemite UMA vez e fecha com o motivo do tardio", async () => {
    const admin = adminFalso({ conversa: conversa({ metadata: marcaSemTexto() }) });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: AGORA,
    });

    expect(decisao).toEqual({ acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO });
    expect(admin.rpcs).toHaveLength(1);
    expect(admin.rpcs[0]!.nome).toBe("emit_event");
    expect((admin.rpcs[0]!.args.p_metadata as Record<string, unknown>).motivo).toBe(
      MOTIVO_DO_TURNO_TARDIO,
    );
    const escrita = marcaEscrita(admin);
    expect(escrita.motivo_do_fechamento).toBe(MOTIVO_DO_TURNO_TARDIO);
    expect(escrita.resolvido_em).toBe(AGORA.toISOString());
  });

  it("a segunda conclusão da mesma derivação não reemite (a marca já está fechada)", async () => {
    const fechada = marcaSemTexto({
      resolvido_em: AGORA.toISOString(),
      motivo_do_fechamento: MOTIVO_DO_TURNO_TARDIO,
    });
    const admin = adminFalso({ conversa: conversa({ metadata: fechada }) });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: new Date("2026-12-10T12:31:00.000Z"),
    });

    expect(decisao).toEqual({ acao: "nada", porque: "ja_resolvido" });
    expect(admin.rpcs).toHaveLength(0);
    expect(admin.escritas).toHaveLength(0);
  });

  it("o fechamento RELÊ o metadata: `texto_usado_em` gravado no meio-tempo não é apagado", async () => {
    // O turno responde COM a transcrição enquanto a reação já decidiu responder.
    // A releitura do `metadata` no fechamento é o que impede o UPDATE de escrever
    // por cima o objeto lido no começo — sem ela, a anotação sumiria e o turno
    // tardio já enfileirado falaria de novo.
    const admin = adminFalso({
      conversa: conversa({ metadata: marcaSemTexto() }),
      metadataNaReleitura: marcaSemTexto({ texto_usado_em: "2026-12-10T12:29:59.000Z" }),
    });

    await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: AGORA,
    });

    const escrita = marcaEscrita(admin);
    expect(escrita.texto_usado_em).toBe("2026-12-10T12:29:59.000Z");
    expect(escrita.message_id).toBe("msg1");
  });
});

describe("anotação do turno: o texto foi usado (#5928)", () => {
  it("grava `texto_usado_em` e `resolvido_em` condicionado ao job E à mensagem da marca", async () => {
    const consultas: Array<{ sql: string; params?: unknown[] }> = [];
    const ok = await marcarTextoUsadoNaRespostaSemTexto(
      {
        query: async (sql: string, params?: unknown[]) => {
          consultas.push({ sql, params });
          return { rows: [{ id: "conv1" }] };
        },
      },
      {
        organizationId: "org1",
        conversationId: "conv1",
        messageId: "msg1",
        jobId: "job-antigo",
        agora: new Date("2026-12-10T12:01:00.000Z"),
      },
    );

    expect(ok).toBe(true);
    expect(consultas).toHaveLength(1);
    const { sql, params } = consultas[0]!;
    expect(sql).toContain("'texto_usado_em', $5::text");
    expect(sql).toContain(`'motivo_do_fechamento', '${MOTIVO_DO_TEXTO_USADO}'::text`);
    expect(sql).toContain("->> 'message_id' = $3::text");
    expect(sql).toContain("->> 'job_id' = $4::text");
    expect(params).toEqual([
      "conv1",
      "org1",
      "msg1",
      "job-antigo",
      "2026-12-10T12:01:00.000Z",
    ]);
  });

  it("marca de outro job → false, sem lançar (não anota o áudio de outro turno)", async () => {
    const ok = await marcarTextoUsadoNaRespostaSemTexto(
      { query: async () => ({ rows: [] }) },
      { organizationId: "org1", conversationId: "conv1", messageId: "msg1", jobId: "job-novo" },
    );
    expect(ok).toBe(false);
  });

  it("a falha do banco não derruba o turno: devolve false", async () => {
    const ok = await marcarTextoUsadoNaRespostaSemTexto(
      {
        query: async () => {
          throw new Error("conexao caiu");
        },
      },
      { organizationId: "org1", conversationId: "conv1", messageId: "msg1", jobId: "job-antigo" },
    );
    expect(ok).toBe(false);
  });
});
