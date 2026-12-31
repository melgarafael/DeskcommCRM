import { describe, expect, it, vi } from "vitest";

/**
 * #5309 — o áudio que fica pronto DEPOIS do teto da espera não morre em silêncio.
 *
 * Medido na issue (produção, um áudio de 12:08): a transcrição falhou por
 * infraestrutura, o turno esperou `TETO_DA_ESPERA_DA_DERIVACAO_MS` (120 s) e
 * respondeu "recebi um áudio e por aqui eu não consigo ouvi-lo". A 12:24:04 a
 * derivação ficou `ready`, com o texto certo — e nenhum turno novo rodou: a
 * reação do worker só olhava a marca de HANDOFF, e não houve handoff. A
 * pergunta do áudio nunca foi respondida.
 *
 * O desenho (o mesmo do handoff, #2210): o turno que estourou o teto grava uma
 * marca com o `message_id` do áudio e o `job_id` dele; a reação do worker lê
 * essa marca e reenfileira o turno UMA vez, desde que ninguém tenha assumido, um
 * humano não tenha respondido depois e a conversa não tenha andado (mensagem
 * mais nova do cliente = o turno dela responde, lendo a transcrição).
 *
 * A régua `ultimaInboundJaRespondida` continua valendo para todos — o turno que
 * respondeu sem o texto calaria o tardio, então a marca autoriza ignorar
 * SOMENTE a linha daquele job, e só para aquela mensagem.
 */

const { devolverMock } = vi.hoisted(() => ({ devolverMock: vi.fn(async () => ({ ok: true })) }));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/escalacao/retomada", () => ({
  devolverAtendimentoAoAgente: devolverMock,
}));

import type { ConversaEmHandoff } from "@/lib/escalacao/handoff-tecnico";
import {
  CHAVE_DA_RESPOSTA_SEM_TEXTO,
  MOTIVO_DO_TURNO_TARDIO,
  decidirReacaoAposDerivacao,
  lerMarcaDeRespostaSemTexto,
  marcarRespostaSemTexto,
  reagirAConclusaoDeDerivacao,
} from "@/lib/escalacao/handoff-tecnico";
import { ultimaInboundJaRespondida } from "@/lib/agent-engine/agent/turno-ja-respondido";

const AUDIO_EM = "2026-11-02T15:08:16.000Z";
const MARCADO_EM = "2026-11-02T15:10:27.000Z";

/** A conversa como a issue a mediu: em automático, ninguém assumiu, nada encerrado. */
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

/** A marca que o turno que estourou o teto grava (#5309). */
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

describe("decisão: a transcrição chegou depois da resposta sem o texto", () => {
  it("sem nenhuma marca, nada acontece (comportamento anterior preservado)", () => {
    expect(
      decidirReacaoAposDerivacao({ conversa: conversa(), messageId: "msg1", agora: new Date() }),
    ).toEqual({ acao: "nada", porque: "sem_marca" });
  });

  it("marca do áudio + ninguém assumiu + conversa parada → reenfileira o turno tardio", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({ metadata: marcaSemTexto() }),
      messageId: "msg1",
      // O relógio é PINADO a minutos da marca: desde o #5928 a marca vence em
      // 24 h, e `new Date()` sobre uma fixture de 02/11 mediria a expiração em
      // vez da reemissão.
      agora: new Date("2026-11-02T15:24:04.000Z"),
      humanoRespondeuDepoisDaMarca: false,
      conversaAndouDepois: false,
    });
    expect(decisao).toEqual({ acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO });
  });

  it("humano assumiu → nada (a conversa é dele)", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({ metadata: marcaSemTexto(), assigned_to_user_id: "user-1" }),
      messageId: "msg1",
      agora: new Date(),
      humanoRespondeuDepoisDaMarca: false,
      conversaAndouDepois: false,
    });
    expect(decisao).toEqual({ acao: "nada", porque: "humano_assumiu" });
  });

  it("humano respondeu sem assumir → nada", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({ metadata: marcaSemTexto() }),
      messageId: "msg1",
      agora: new Date(),
      humanoRespondeuDepoisDaMarca: true,
      conversaAndouDepois: false,
    });
    expect(decisao).toEqual({ acao: "nada", porque: "humano_respondeu" });
  });

  it("a conversa andou (mensagem mais nova) → nada: o turno dela responde com a transcrição", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({ metadata: marcaSemTexto() }),
      messageId: "msg1",
      agora: new Date(),
      humanoRespondeuDepoisDaMarca: false,
      conversaAndouDepois: true,
    });
    expect(decisao).toEqual({ acao: "nada", porque: "conversa_andou" });
  });

  it("marca já resolvida → nada (não responde duas vezes o mesmo áudio)", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({
        metadata: marcaSemTexto({ resolvido_em: "2026-11-02T15:24:04.000Z" }),
      }),
      messageId: "msg1",
      agora: new Date(),
    });
    expect(decisao).toEqual({ acao: "nada", porque: "ja_resolvido" });
  });

  it("marca de OUTRO áudio → nada", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({ metadata: marcaSemTexto() }),
      messageId: "msg2",
      agora: new Date(),
    });
    expect(decisao).toEqual({ acao: "nada", porque: "outra_mensagem" });
  });

  it("não muda o caminho do handoff (#2210): marca de handoff continua devolvendo", () => {
    const decisao = decidirReacaoAposDerivacao({
      conversa: conversa({
        bot_silenced_until: "infinity",
        last_handoff_reason: "sem transcrição de texto disponível",
        metadata: {
          handoff_tecnico: {
            causa: "derivacao_ausente",
            message_id: "msg1",
            motivo_gravado: "sem transcrição de texto disponível",
            marcado_em: MARCADO_EM,
          },
        },
      }),
      messageId: "msg1",
      agora: new Date(),
      humanoRespondeuDepoisDaMarca: false,
      conversaAndouDepois: true, // irrelevante para o handoff: ele já sabe devolver
    });
    expect(decisao).toEqual({ acao: "devolver" });
  });
});

describe("a marca do turno que estourou o teto", () => {
  it("grava message_id, job_id e marcado_em no metadata da conversa", async () => {
    const consultas: Array<{ sql: string; params?: unknown[] }> = [];
    const ok = await marcarRespostaSemTexto(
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
        agora: new Date(MARCADO_EM),
      },
    );
    expect(ok).toBe(true);
    expect(consultas).toHaveLength(1);
    expect(consultas[0]!.sql).toContain("jsonb_build_object('resposta_sem_texto'");
    expect(consultas[0]!.params).toEqual(["conv1", "org1", "msg1", "job-antigo", MARCADO_EM]);
  });

  it("conversa inexistente → false, sem lançar", async () => {
    const ok = await marcarRespostaSemTexto(
      { query: async () => ({ rows: [] }) },
      { organizationId: "org1", conversationId: "nao-existe", messageId: "msg1", jobId: "job-antigo" },
    );
    expect(ok).toBe(false);
  });

  it("lê a marca de volta, inclusive resolvida", () => {
    expect(lerMarcaDeRespostaSemTexto(marcaSemTexto())).toEqual({
      message_id: "msg1",
      job_id: "job-antigo",
      marcado_em: MARCADO_EM,
    });
    expect(
      lerMarcaDeRespostaSemTexto(marcaSemTexto({ resolvido_em: "2026-11-02T15:24:04.000Z" }))
        ?.resolvido_em,
    ).toBe("2026-11-02T15:24:04.000Z");
    expect(lerMarcaDeRespostaSemTexto({ resposta_sem_texto: { message_id: "msg1" } })).toBeNull();
  });
});

/** Admin do Supabase de mentira: registra escritas e respostas por tabela. */
function adminFalso(estado: {
  conversa: unknown;
  audioEm?: string;
  novas?: Array<{ id: string }>;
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
        return construtor(tabela, () => ({ data: estado.conversa, error: null }));
      }
      // messages: três perguntas diferentes — resposta humana (`in sent_via`),
      // o áudio (`select created_at`) e as inbound mais novas (`select id` +
      // `direction = inbound`). O dublê separa pelas chamadas.
      return construtor(tabela, (chamadas) => {
        if (chamadas.some(([metodo]) => metodo === "in")) return { data: [], error: null };
        if (chamadas.some(([metodo, args]) => metodo === "select" && args[0] === "created_at"))
          return { data: { created_at: estado.audioEm ?? AUDIO_EM }, error: null };
        return { data: estado.novas ?? [], error: null };
      });
    },
    rpc(nome: string, args: Record<string, unknown>) {
      rpcs.push({ nome, args });
      return Promise.resolve({ data: null, error: null });
    },
  };
}

describe("reação do worker quando a transcrição fica pronta depois do teto", () => {
  it("reenfileira UM turno com o motivo do tardio e fecha a marca", async () => {
    const admin = adminFalso({
      conversa: conversa({ metadata: marcaSemTexto() }),
      novas: [],
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: new Date("2026-11-02T15:24:04.000Z"),
    });

    expect(decisao).toEqual({ acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO });
    expect(admin.rpcs).toHaveLength(1);
    expect(admin.rpcs[0]!.nome).toBe("emit_event");
    expect(admin.rpcs[0]!.args.p_event_type).toBe("ai_agent.dispatch_requested");
    expect(admin.rpcs[0]!.args.p_entity_id).toBe("msg1");
    expect((admin.rpcs[0]!.args.p_metadata as Record<string, unknown>).motivo).toBe(
      MOTIVO_DO_TURNO_TARDIO,
    );
    const patch = admin.escritas.find((e) => e.tabela === "conversations")!;
    expect(
      ((patch.patch.metadata as Record<string, unknown>)[CHAVE_DA_RESPOSTA_SEM_TEXTO] as Record<
        string,
        unknown
      >).resolvido_em,
    ).toBe("2026-11-02T15:24:04.000Z");
  });

  it("segunda conclusão da mesma derivação não reenfileira de novo", async () => {
    const admin = adminFalso({
      conversa: conversa({
        metadata: marcaSemTexto({ resolvido_em: "2026-11-02T15:24:04.000Z" }),
      }),
      novas: [],
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
    });

    expect(decisao).toEqual({ acao: "nada", porque: "ja_resolvido" });
    expect(admin.rpcs).toHaveLength(0);
  });

  it("chegou mensagem mais nova → não reenfileira (o turno dela responde)", async () => {
    const admin = adminFalso({
      conversa: conversa({ metadata: marcaSemTexto() }),
      novas: [{ id: "msg2" }],
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
    });

    expect(decisao).toEqual({ acao: "nada", porque: "conversa_andou" });
    expect(admin.rpcs).toHaveLength(0);
  });

  it("marca velha de handoff de OUTRO áudio, ainda aberta, não desliga o turno tardio deste", async () => {
    // Só a reação à derivação do PRÓPRIO áudio grava `resolvido_em`. Se a
    // derivação de msg0 terminou `failed` (ou a reação desistiu), a chave
    // `handoff_tecnico` fica aberta até o próximo handoff — mesmo depois de a
    // equipe devolver a conversa ao agente. O áudio novo é msg1.
    const admin = adminFalso({
      conversa: conversa({
        last_handoff_reason: "atendimento retomado pelo agente",
        metadata: {
          handoff_tecnico: {
            causa: "derivacao_ausente",
            message_id: "msg0",
            motivo_gravado: "sem transcrição de texto disponível",
            marcado_em: "2026-10-30T10:00:00.000Z",
          },
          ...marcaSemTexto(),
        },
      }),
      novas: [],
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
      agora: new Date("2026-11-02T15:24:04.000Z"),
    });

    expect(decisao).toEqual({ acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO });
    expect(admin.rpcs).toHaveLength(1);
    expect(admin.rpcs[0]!.nome).toBe("emit_event");
    expect((admin.rpcs[0]!.args.p_metadata as Record<string, unknown>).motivo).toBe(
      MOTIVO_DO_TURNO_TARDIO,
    );
    expect(devolverMock).not.toHaveBeenCalled();
  });

  it("handoff (#2210) continua devolvendo e reenfileirando sem passar pela marca nova", async () => {
    const admin = adminFalso({
      conversa: conversa({
        bot_silenced_until: "infinity",
        last_handoff_reason: "sem transcrição de texto disponível",
        metadata: {
          handoff_tecnico: {
            causa: "derivacao_ausente",
            message_id: "msg1",
            motivo_gravado: "sem transcrição de texto disponível",
            marcado_em: MARCADO_EM,
          },
        },
      }),
      novas: [],
    });

    const decisao = await reagirAConclusaoDeDerivacao(admin as never, {
      organizationId: "org1",
      conversationId: "conv1",
      messageId: "msg1",
      requestId: "req1",
    });

    expect(decisao).toEqual({ acao: "devolver" });
    expect(devolverMock).toHaveBeenCalledTimes(1);
    expect(admin.rpcs).toHaveLength(1);
    expect((admin.rpcs[0]!.args.p_metadata as Record<string, unknown>).motivo).toBe(
      "derivacao_concluiu_apos_handoff",
    );
  });
});

describe("a régua que cala turno repetido autoriza SÓ o job da marca", () => {
  it("sem a opção, a consulta não conhece a marca (comportamento anterior)", async () => {
    const consultas: Array<{ sql: string; params?: unknown[] }> = [];
    await ultimaInboundJaRespondida(
      {
        query: async (sql: string, params?: unknown[]) => {
          consultas.push({ sql, params });
          return { rows: [{ respondida: false }] };
        },
      } as never,
      { organizationId: "org1", contactId: "cont1", conversationId: "conv1", jobId: "job-novo" },
    );
    expect(consultas[0]!.sql).toContain("resposta_sem_texto");
    expect(consultas[0]!.params?.[4]).toBeNull();
  });

  it("com o áudio marcado, a régua recebe o message_id e exclui a linha do job autorizado", async () => {
    const consultas: Array<{ sql: string; params?: unknown[] }> = [];
    const respondida = await ultimaInboundJaRespondida(
      {
        query: async (sql: string, params?: unknown[]) => {
          consultas.push({ sql, params });
          return { rows: [{ respondida: false }] };
        },
      } as never,
      { organizationId: "org1", contactId: "cont1", conversationId: "conv1", jobId: "job-novo" },
      { inboundMessageId: "msg1" },
    );
    const { sql, params } = consultas[0]!;
    expect(respondida).toBe(false);
    expect(params?.[4]).toBe("msg1");
    expect(sql).toContain("a.message_id is distinct from $5::text");
    expect(sql).toContain("s.job_id::text <> a.job_id");
  });
});
