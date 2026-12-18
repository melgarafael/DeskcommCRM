/**
 * Bordas da seleção de novidades que `selecionar.test.ts` não cobre: dado
 * torto que fura o schema (data impossível, versão ilegível dentro do arquivo),
 * relógio no limite do dia, destinos vazios, leitura tolerante do arquivo.
 */
import { describe, expect, it } from "vitest";

import { MAXIMO_DE_ITENS, selecionarNovidades } from "./selecionar";
import { type ArquivoDeNovidades, lerArquivoDeNovidadesOuVazio } from "./tipos";

const DESTINOS = [
  { href: "/app/inbox", label: "Inbox" },
  { href: "/app/agenda", label: "Agenda" },
  { href: "/app/funis", label: "Funis" },
];

const item = (tela: string, texto = `Novidade em ${tela} para quem usa`) => ({ texto, tela });

function arq(...releases: { versao: string; data: string; itens: ReturnType<typeof item>[] }[]): ArquivoDeNovidades {
  return { formato: 1, releases };
}

function sel(over: Partial<Parameters<typeof selecionarNovidades>[0]> & { arquivo: ArquivoDeNovidades }) {
  return selecionarNovidades({
    versaoInstalada: "1.157.0",
    vistaAte: null,
    agora: new Date("2026-12-20T12:00:00Z"),
    idioma: "pt-BR",
    destinos: DESTINOS,
    ...over,
  });
}

describe("novidades — janela de 14 dias no limite do relógio", () => {
  const a = arq({ versao: "1.157.0", data: "2026-12-06", itens: [item("/app/inbox")] });

  it("23:59 do 14º dia ainda mostra; 00:00 do 15º já não", () => {
    expect(sel({ arquivo: a, agora: new Date("2026-12-20T23:59:59Z") })).not.toBeNull();
    expect(sel({ arquivo: a, agora: new Date("2026-12-21T00:00:00Z") })).toBeNull();
  });

  it("release com data no futuro (relógio atrasado) ainda aparece", () => {
    const futura = arq({ versao: "1.157.0", data: "2027-01-10", itens: [item("/app/inbox")] });
    expect(sel({ arquivo: futura })).not.toBeNull();
  });

  it("data impossível que passa na regex (2026-13-45) não derruba: quem nunca viu fica sem modal", () => {
    const torta = arq({ versao: "1.157.0", data: "2026-13-45", itens: [item("/app/inbox")] });
    expect(() => sel({ arquivo: torta })).not.toThrow();
    expect(sel({ arquivo: torta })).toBeNull();
  });

  it("a janela de 14 dias NÃO vale para quem já tem registro", () => {
    const velha = arq({ versao: "1.157.0", data: "2026-01-01", itens: [item("/app/inbox")] });
    expect(sel({ arquivo: velha, vistaAte: "1.156.0" })?.itens).toHaveLength(1);
  });

  it("registro ilegível + release velha: vale como quem nunca viu, e nada aparece", () => {
    const velha = arq({ versao: "1.157.0", data: "2026-01-01", itens: [item("/app/inbox")] });
    expect(sel({ arquivo: velha, vistaAte: "lixo" })).toBeNull();
  });
});

describe("novidades — dado torto dentro do arquivo", () => {
  it("release com versão ilegível é ignorada, sem exceção, e as boas seguem", () => {
    const a = arq(
      { versao: "abc", data: "2026-12-19", itens: [item("/app/agenda")] },
      { versao: "1.157.0", data: "2026-12-19", itens: [item("/app/inbox")] },
    );
    const r = sel({ arquivo: a });
    expect(r?.itens.map((i) => i.tela)).toEqual(["/app/inbox"]);
  });

  it("sem nenhum destino visível, nada abre", () => {
    const a = arq({ versao: "1.157.0", data: "2026-12-19", itens: [item("/app/inbox")] });
    expect(sel({ arquivo: a, destinos: [] })).toBeNull();
  });

  it("três telas reais do catálogo, na ordem do arquivo", () => {
    const a = arq({
      versao: "1.157.0",
      data: "2026-12-19",
      itens: [item("/app/inbox"), item("/app/agenda"), item("/app/funis")],
    });
    expect(sel({ arquivo: a })?.itens.map((i) => i.rotulo)).toEqual(["Inbox", "Agenda", "Funis"]);
  });

  it("exatamente 8 itens passam todos; o 9º é cortado", () => {
    const itens = Array.from({ length: MAXIMO_DE_ITENS + 1 }, (_, n) => item("/app/inbox", `Frase número ${n + 1} da release`));
    const r = sel({ arquivo: arq({ versao: "1.157.0", data: "2026-12-19", itens }) });
    expect(r?.itens).toHaveLength(8);
    expect(r?.itens.at(-1)?.texto).toBe("Frase número 8 da release");
  });

  it("tradução só em inglês: o espanhol cai no português, e o inglês usa a sua", () => {
    const a = arq({
      versao: "1.157.0",
      data: "2026-12-19",
      itens: [{ texto: "Agora dá para filtrar por etiqueta", en: "You can now filter by tag", tela: "/app/inbox" }],
    });
    expect(sel({ arquivo: a, idioma: "es" })?.itens[0]?.texto).toBe("Agora dá para filtrar por etiqueta");
    expect(sel({ arquivo: a, idioma: "en" })?.itens[0]?.texto).toBe("You can now filter by tag");
  });
});

describe("novidades — o arquivo lido em produção", () => {
  const bom = { formato: 1, releases: [{ versao: "1.157.0", data: "2026-12-19", itens: [item("/app/inbox")] }] };

  it("arquivo válido passa inteiro", () => {
    expect(lerArquivoDeNovidadesOuVazio(bom).releases).toHaveLength(1);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["texto", "novidades"],
    ["formato futuro", { ...bom, formato: 2 }],
    ["sem releases", { formato: 1 }],
    ["versão repetida", { formato: 1, releases: [bom.releases[0], bom.releases[0]] }],
    ["tela fora de /app", { formato: 1, releases: [{ ...bom.releases[0], itens: [item("/login")] }] }],
    ["frase curta", { formato: 1, releases: [{ ...bom.releases[0], itens: [{ texto: "curta", tela: "/app/inbox" }] }] }],
    ["release sem itens", { formato: 1, releases: [{ ...bom.releases[0], itens: [] }] }],
  ])("ilegível (%s) vira 'sem novidades', nunca exceção", (_nome, cru) => {
    expect(() => lerArquivoDeNovidadesOuVazio(cru)).not.toThrow();
    expect(lerArquivoDeNovidadesOuVazio(cru).releases).toEqual([]);
  });
});
