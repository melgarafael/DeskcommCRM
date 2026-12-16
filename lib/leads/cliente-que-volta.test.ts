/**
 * A16 — o cliente que volta: a decisão de LIBERAR a conversa quando um negócio
 * nasce por retomada.
 *
 * A assimetria é proposital (como em `active-lead.test.ts`): há mais casos
 * provando que a função SE RECUSA a devolver do que provando que devolve.
 * Devolver a conversa errada põe a IA para falar onde uma pessoa decidiu calar.
 */
import { describe, expect, it } from "vitest";

import {
  decidirLiberacaoDaConversa,
  type ConversaDoCliente,
  type EntradaDaDecisao,
} from "./cliente-que-volta";

const AGORA = Date.parse("2026-12-05T12:00:00.000Z");

const conversa = (over: Partial<ConversaDoCliente> = {}): ConversaDoCliente => ({
  status: "open",
  assignee_kind: null,
  assigned_to_user_id: null,
  bot_silenced_until: "infinity",
  ...over,
});

const entrada = (over: Partial<EntradaDaDecisao> = {}): EntradaDaDecisao => ({
  opcaoLigada: true,
  negocio: { source: "retomada", status: "open" },
  contato: { ai_opt_out: false, force_human: false },
  conversa: conversa(),
  agora: AGORA,
  ...over,
});

describe("decidirLiberacaoDaConversa", () => {
  it("devolve quando a retomada nasce e a conversa está calada sem ninguém no comando", () => {
    expect(decidirLiberacaoDaConversa(entrada())).toEqual({ acao: "devolver" });
  });

  it("devolve também quando o silêncio tem um prazo que ainda não venceu", () => {
    const d = decidirLiberacaoDaConversa(
      entrada({ conversa: conversa({ bot_silenced_until: "2026-12-06T12:00:00.000Z" }) }),
    );
    expect(d).toEqual({ acao: "devolver" });
  });

  it("não faz nada com a opção desligada (o padrão)", () => {
    expect(decidirLiberacaoDaConversa(entrada({ opcaoLigada: false }))).toEqual({
      acao: "pular",
      motivo: "opcao_desligada",
    });
  });

  it("só vale para negócio nascido por retomada", () => {
    const d = decidirLiberacaoDaConversa(
      entrada({ negocio: { source: "whatsapp", status: "open" } }),
    );
    expect(d).toEqual({ acao: "pular", motivo: "nao_e_retomada" });
  });

  it("não devolve para negócio que já não está aberto", () => {
    const d = decidirLiberacaoDaConversa(
      entrada({ negocio: { source: "retomada", status: "lost" } }),
    );
    expect(d).toEqual({ acao: "pular", motivo: "negocio_encerrado" });
  });

  it("respeita o contato marcado para atendimento humano para sempre", () => {
    expect(
      decidirLiberacaoDaConversa(entrada({ contato: { ai_opt_out: true, force_human: false } })),
    ).toEqual({ acao: "pular", motivo: "contato_sempre_humano" });
    expect(
      decidirLiberacaoDaConversa(entrada({ contato: { ai_opt_out: false, force_human: true } })),
    ).toEqual({ acao: "pular", motivo: "contato_sempre_humano" });
  });

  it("não tira a conversa de uma pessoa que a assumiu", () => {
    expect(
      decidirLiberacaoDaConversa(
        entrada({ conversa: conversa({ assignee_kind: "user", assigned_to_user_id: "u1" }) }),
      ),
    ).toEqual({ acao: "pular", motivo: "pessoa_no_comando" });
    // dono humano sem o tipo preenchido também conta
    expect(
      decidirLiberacaoDaConversa(entrada({ conversa: conversa({ assigned_to_user_id: "u1" }) })),
    ).toEqual({ acao: "pular", motivo: "pessoa_no_comando" });
  });

  it("não há o que devolver quando a IA já está falando", () => {
    for (const ate of [null, "2026-12-05T11:00:00.000Z"]) {
      expect(
        decidirLiberacaoDaConversa(entrada({ conversa: conversa({ bot_silenced_until: ate }) })),
      ).toEqual({ acao: "pular", motivo: "ia_ja_ativa" });
    }
  });

  it("não devolve conversa encerrada nem ausente", () => {
    expect(
      decidirLiberacaoDaConversa(entrada({ conversa: conversa({ status: "closed" }) })),
    ).toEqual({ acao: "pular", motivo: "sem_conversa_aberta" });
    expect(decidirLiberacaoDaConversa(entrada({ conversa: null }))).toEqual({
      acao: "pular",
      motivo: "sem_conversa_aberta",
    });
  });

  it("falha fechada: contato ilegível não devolve", () => {
    expect(decidirLiberacaoDaConversa(entrada({ contato: null }))).toEqual({
      acao: "pular",
      motivo: "contato_ilegivel",
    });
  });

  it("silêncio com valor que não é instante conta como silêncio sem prazo", () => {
    expect(
      decidirLiberacaoDaConversa(entrada({ conversa: conversa({ bot_silenced_until: "lixo" }) })),
    ).toEqual({ acao: "devolver" });
  });
});

import { devolverConversaNaRetomada } from "@/lib/leads/cliente-que-volta";

describe("devolverConversaNaRetomada — a opção por funil", () => {
  it("só o true explícito liga", () => {
    expect(devolverConversaNaRetomada({ retomada: { devolver_conversa: true } })).toBe(true);
  });
  it.each([
    ["sem settings", null],
    ["chave ausente", {}],
    ["false", { retomada: { devolver_conversa: false } }],
    ["bloco que não é objeto", { retomada: true }],
    ["bloco lista", { retomada: [true] }],
    ["texto 'true'", { retomada: { devolver_conversa: "true" } }],
    ["número 1", { retomada: { devolver_conversa: 1 } }],
  ])("%s é desligado", (_nome, settings) => {
    expect(devolverConversaNaRetomada(settings as Record<string, unknown> | null)).toBe(false);
  });
});
