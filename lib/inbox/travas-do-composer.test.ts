import { describe, expect, it } from "vitest";

import { CHANNEL_CAPABILITIES, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";

import { travasDoComposer, type ContextoDasTravas } from "./travas-do-composer";

// Pergunta à capacidade, nunca ao nome: o canal que proíbe texto livre fora da janela de 24h.
const CANAL_REGULADO = Object.entries(CHANNEL_CAPABILITIES).find(
  ([, c]) => c.freeformOutsideWindow === false,
)?.[0];
if (!CANAL_REGULADO) throw new Error("nenhum canal com janela regulatória na matriz");

/**
 * As travas do compositor, numa função só (chat flutuante do funil).
 *
 * O Inbox e o chat flutuante montam o MESMO compositor; o que prende os dois à
 * mesma regra é esta função. Cada caso aqui é uma trava que o Inbox já tinha
 * em linha — se a função esquecer uma, o funil passa a deixar sair o que o
 * Inbox barra.
 */
const ctx = (extra: Partial<ContextoDasTravas> = {}): ContextoDasTravas => ({
  agora: new Date("2026-12-12T12:00:00Z"),
  t: (texto) => texto,
  usuarioId: "eu",
  suporteSomenteLeitura: false,
  bloquearAteAssumir: false,
  participaDoAtendimento: false,
  ...extra,
});

const base = {
  status: "open",
  is_group: false,
  contact_id: "c1",
  channel_session_id: "s1",
  assigned_to_user_id: "eu",
  last_inbound_at: "2026-12-12T11:00:00Z",
  contacts: { id: "c1", name: "Ana", is_blocked: false, is_anonymized: false },
  channel_sessions: { provider: DEFAULT_CHANNEL_PROVIDER },
};

describe("travasDoComposer", () => {
  it("conversa comum: nada trava, agendamento ligado", () => {
    const tr = travasDoComposer(base, ctx());
    expect(tr).toEqual({
      mencaoNoGrupo: false,
      agendamentoLigado: true,
      blockedReason: null,
      janelaFechada: null,
      disabled: false,
      aguardandoAssumir: false,
      recusaNotaDeVoz: false,
    });
  });

  it("contato bloqueado dá o motivo do contato", () => {
    const tr = travasDoComposer(
      { ...base, contacts: { ...base.contacts, is_blocked: true } },
      ctx(),
    );
    expect(tr.blockedReason).toBe("Contato bloqueado — envio de mensagens desabilitado.");
  });

  it("suporte só leitura vence o motivo do contato e desliga o agendamento", () => {
    const tr = travasDoComposer(
      { ...base, contacts: { ...base.contacts, is_blocked: true } },
      ctx({ suporteSomenteLeitura: true }),
    );
    expect(tr.blockedReason).toBe("Acompanhamento somente leitura");
    expect(tr.agendamentoLigado).toBe(false);
  });

  it("comentário do YouTube bloqueia o texto direto e diz quem responde em público", () => {
    const tr = travasDoComposer(
      {
        ...base,
        channel_session_id: "sess-youtube",
        metadata: { origem_da_conversa: "comentario_do_youtube" },
      },
      ctx(),
    );
    expect(tr.blockedReason).toBe(
      "Comentário público do YouTube não recebe mensagem direta. A resposta pública fica com gerente ou administrador.",
    );
    expect(tr.agendamentoLigado).toBe(false);
  });

  it("conversa encerrada desabilita", () => {
    expect(travasDoComposer({ ...base, status: "closed" }, ctx()).disabled).toBe(true);
  });

  it("trava até assumir: só com a opção ligada e para quem não é o dono", () => {
    expect(
      travasDoComposer({ ...base, assigned_to_user_id: "outra" }, ctx()).aguardandoAssumir,
    ).toBe(false);
    expect(
      travasDoComposer({ ...base, assigned_to_user_id: "outra" }, ctx({ bloquearAteAssumir: true }))
        .aguardandoAssumir,
    ).toBe(true);
    expect(travasDoComposer(base, ctx({ bloquearAteAssumir: true })).aguardandoAssumir).toBe(false);
    expect(
      travasDoComposer(
        { ...base, assigned_to_user_id: "outra" },
        ctx({ bloquearAteAssumir: true, participaDoAtendimento: true }),
      ).aguardandoAssumir,
    ).toBe(false);
  });

  it("janela de 24h fechada num canal regulado barra a resposta", () => {
    const tr = travasDoComposer(
      {
        ...base,
        channel_sessions: { provider: CANAL_REGULADO },
        last_inbound_at: "2026-12-10T11:00:00Z",
      },
      ctx(),
    );
    expect(tr.janelaFechada).toMatch(/janela de 24h fechou/);
  });

  it("sem conversa (ainda carregando): nada inventado", () => {
    const tr = travasDoComposer(null, ctx());
    expect(tr.blockedReason).toBeNull();
    expect(tr.janelaFechada).toBeNull();
    expect(tr.agendamentoLigado).toBe(false);
  });
});
