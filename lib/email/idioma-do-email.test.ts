/**
 * A PRECEDÊNCIA DO IDIOMA DO E-MAIL (#4302) — destinatário → organização →
 * instalação → pt-BR.
 *
 * Por que isto é teste e não comentário: a ordem é a REGRA do produto. Um molde
 * que consulte as fontes por conta própria acerta hoje e diverge no mês que
 * vem; e foi assim que o e-mail ficou em português com a tela em espanhol.
 * Aqui a regra é uma função só, e cada elo tem um caso que o derruba.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { idiomaDaInstalacao, idiomaDoEmail } from "./idioma-do-email";

describe("(b) precedência: destinatário vence organização, organização vence instalação", () => {
  it("o destinatário manda, mesmo com organização e instalação em outro idioma", () => {
    expect(
      idiomaDoEmail({ destinatario: "es", organizacao: "pt-BR", instalacao: "pt-BR" }),
    ).toBe("es");
  });

  it("sem preferência do destinatário, vale a organização", () => {
    expect(idiomaDoEmail({ destinatario: null, organizacao: "es", instalacao: "pt-BR" })).toBe("es");
  });

  it("sem destinatário nem organização, vale o APP_LOCALE da instalação", () => {
    expect(idiomaDoEmail({ instalacao: "es" })).toBe("es");
    expect(idiomaDoEmail({ destinatario: "", organizacao: "  ", instalacao: "es" })).toBe("es");
  });

  it("sem nenhuma das três, cai em pt-BR", () => {
    expect(idiomaDoEmail()).toBe("pt-BR");
    expect(idiomaDoEmail({})).toBe("pt-BR");
    expect(idiomaDoEmail({ destinatario: null, organizacao: null, instalacao: null })).toBe("pt-BR");
  });

  it("a tag inteira casa primeiro, e a regional sem idioma próprio casa pelo primário", () => {
    expect(idiomaDoEmail({ destinatario: "es-MX" })).toBe("es");
    expect(idiomaDoEmail({ organizacao: "es-419" })).toBe("es");
    // `pt-PT` é servido desde a #6017: a variante europeia tem catálogo próprio,
    // e um destinatário de Portugal recebe o texto da língua dele — antes caía
    // no `pt-BR`, que é o que a issue veio corrigir.
    expect(idiomaDoEmail({ destinatario: "pt-PT" })).toBe("pt-PT");
    // E a região de quem PREFERE português não rouba a vez da organização.
    expect(idiomaDoEmail({ destinatario: "pt-PT", organizacao: "es" })).toBe("pt-PT");
  });
});

describe("(c) locale desconhecido ou lixo não quebra — e sai pt-BR", () => {
  it("um locale que o produto não serve cai no padrão, sem lançar", () => {
    for (const lixo of ["xx-YY", "klingon", "de-DE", "es_ES", "??", "  "]) {
      expect(() => idiomaDoEmail({ destinatario: lixo }), `lançou com ${lixo}`).not.toThrow();
      expect(idiomaDoEmail({ destinatario: lixo }), `não caiu no padrão com ${lixo}`).toBe("pt-BR");
    }
  });

  it("valor que nem string é (jsonb torto no user_metadata) também degrada", () => {
    // `user_metadata` é jsonb: o campo já chegou como número e como objeto em
    // instalações antigas, e um `.split` num deles derrubaria o envio.
    const tortos = [42, {}, [], true] as unknown as string[];
    for (const torto of tortos) {
      expect(() => idiomaDoEmail({ destinatario: torto })).not.toThrow();
      expect(idiomaDoEmail({ destinatario: torto })).toBe("pt-BR");
    }
  });

  it("lixo no destinatário não esconde a organização válida", () => {
    expect(idiomaDoEmail({ destinatario: "xx-YY", organizacao: "es" })).toBe("es");
  });

  it("`en` é servido desde que entrou nas telas principais, e a variante regional casa pelo primário", () => {
    // Os moldes seguem o dicionário: servir o idioma no registro bastou para o
    // e-mail sair em inglês, sem tocar em molde nenhum. Frase sem `en` cai no
    // português, como na tela.
    expect(idiomaDoEmail({ destinatario: "en" })).toBe("en");
    expect(idiomaDoEmail({ destinatario: "en-GB" })).toBe("en");
  });
});

describe("APP_LOCALE da instalação", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("lê o idioma que o instalador gravou", () => {
    vi.stubEnv("APP_LOCALE", "es");
    expect(idiomaDaInstalacao()).toBe("es");
  });

  it("ausente ou inválido cai em pt-BR — env não derruba o envio", () => {
    vi.stubEnv("APP_LOCALE", "");
    expect(idiomaDaInstalacao()).toBe("pt-BR");
    vi.stubEnv("APP_LOCALE", "2");
    expect(idiomaDaInstalacao()).toBe("pt-BR");
    vi.stubEnv("APP_LOCALE", "de");
    expect(idiomaDaInstalacao()).toBe("pt-BR");
  });

  it("`fr` é servido: a instalação em francês manda e-mail em francês", () => {
    vi.stubEnv("APP_LOCALE", "fr");
    expect(idiomaDaInstalacao()).toBe("fr");
  });
});
