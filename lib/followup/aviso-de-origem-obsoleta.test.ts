import { describe, expect, it } from "vitest";

import {
  TITULO_AVISO_DE_ORIGEM_OBSOLETA,
  corpoDoAvisoDeOrigemObsoleta,
  tituloDoAvisoDeOrigemObsoleta,
} from "./aviso-de-origem-obsoleta";

/**
 * O TEXTO do aviso de origem obsoleta (#5545).
 *
 * A Central mostra título e corpo como foram GRAVADOS — não passam por `t()` na
 * tela. Por isso a tradução tem de existir no dicionário, e é isso que o caso
 * de espanhol mede: se a entrada sumir, `traduzir` degrada para português e a
 * organização em espanhol lê um aviso que não é no idioma dela. O título também
 * é o que a lista da Central mostra; corpo sem o MOTIVO e sem a SAÍDA vira
 * recado que não muda decisão de ninguém.
 */
describe("aviso de origem obsoleta — o texto", () => {
  it("título em português nomeia o que não aconteceu", () => {
    expect(TITULO_AVISO_DE_ORIGEM_OBSOLETA).toBe(
      "Follow-up não iniciado porque o atendimento mudou",
    );
    expect(tituloDoAvisoDeOrigemObsoleta("pt-BR")).toBe(TITULO_AVISO_DE_ORIGEM_OBSOLETA);
  });

  it("espanhol NÃO cai no português: a entrada do dicionário existe", () => {
    const titulo = tituloDoAvisoDeOrigemObsoleta("es");
    expect(titulo).not.toBe(TITULO_AVISO_DE_ORIGEM_OBSOLETA);
    expect(titulo).toContain("atención");
  });

  it("corpo diz o motivo (atendimento encerrado) e a saída (inscrever no painel)", () => {
    const pt = corpoDoAvisoDeOrigemObsoleta(1, "pt-BR");
    expect(pt).toContain("encerrado");
    expect(pt).toContain("inscreva o contato pelo painel");
    // O marcador NÃO pode sobrar na frase entregue ao usuário.
    expect(pt).not.toContain("{quantas}");
  });

  it("corpo no plural conta os fluxos armados", () => {
    const pt = corpoDoAvisoDeOrigemObsoleta(3, "pt-BR");
    expect(pt).toContain("3 follow-ups armados");
    expect(pt).not.toContain("{quantas}");
  });

  it("corpo em espanhol também substitui o marcador", () => {
    const es = corpoDoAvisoDeOrigemObsoleta(2, "es");
    expect(es).toContain("2 follow-ups armados");
    expect(es).not.toContain("{quantas}");
    expect(es).not.toContain("Se quiser");
  });
});
