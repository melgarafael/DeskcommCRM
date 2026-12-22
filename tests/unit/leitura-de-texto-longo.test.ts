/**
 * O custo de ler um texto cresce junto com o tamanho dele, e a resposta para o
 * texto comprido e legítimo é a mesma do curto.
 *
 * O tempo é medido como CRESCIMENTO (o texto 16 vezes maior contra o menor), e
 * não como limite absoluto: máquina lenta atrasa as duas medidas por igual.
 */
import { describe, expect, it } from "vitest";

import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { anonymize, buildPiiPatterns, detectResidualPii } from "@/lib/ai/anonymize";
import { opcaoPeloNumero, type MenuSemIa } from "@/lib/atendimento/menu/modelo";
import { normalizarIdentificador } from "@/lib/contacts/identidades";
import { avaliarRevisaoHumana } from "@/lib/leads/classificacao-inicial";

const MENOR = 2_000;
const VEZES = 16;

/** O melhor de 5: o que sobra de uma pausa da máquina não entra na conta. */
function melhorTempo(ler: () => unknown): number {
  let melhor = Infinity;
  for (let i = 0; i < 5; i += 1) {
    const inicio = performance.now();
    ler();
    melhor = Math.min(melhor, performance.now() - inicio);
  }
  return melhor;
}

/** Linear dá perto de 16; a folga cobre a oscilação da máquina. */
function esperaCrescimentoLinear(ler: (texto: string) => unknown, texto: (n: number) => string) {
  const menor = texto(MENOR);
  const maior = texto(MENOR * VEZES);
  const base = Math.max(melhorTempo(() => ler(menor)), 0.02);
  expect(melhorTempo(() => ler(maior)) / base).toBeLessThan(VEZES * 5);
}

describe("e-mail na conversa que vai para o acervo", () => {
  /** O que conta como endereço: a referência da cobertura. */
  const REFERENCIA = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const cobertura = (texto: string, padrao: RegExp) => {
    const marcado = Array.from(texto, () => ".");
    for (const m of texto.matchAll(padrao)) marcado.fill("X", m.index, m.index + m[0].length);
    return marcado.join("");
  };

  it.each([
    ["simples", "fala com ana.souza+loja@example.com.br, por favor"],
    ["parte local comprida", `${"a".repeat(300)}@example.com`],
    ["domínio comprido", `ana@${"sub.".repeat(200)}example.com`],
    ["colados por hífen", "ana@example.com-bia@example.org"],
    ["colados por número", "ana@example.com1bia@example.org"],
    ["colados por arroba", "ana@example.com@example.org"],
    ["no fim de um texto comprido", `${"tudo certo por aqui, ".repeat(3_000)}ana@example.com`],
  ])("mascara exatamente o que a referência aponta: %s", (_caso, texto) => {
    const esperado = cobertura(texto, REFERENCIA);
    expect(esperado).toContain("X");
    expect(cobertura(texto, buildPiiPatterns().email!)).toBe(esperado);
    const { anonymized } = anonymize(texto);
    expect(anonymized).toContain("[EMAIL]");
    expect(detectResidualPii(anonymized)).toBeNull();
  });

  it("mascara o mesmo que a referência em 30 mil textos sorteados", () => {
    const letras = "abcab@@.1- ";
    let semente = 7;
    const sorteia = (n: number) => {
      semente = (semente * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((semente / 2_147_483_648) * n);
    };
    let comEndereco = 0;
    for (let i = 0; i < 30_000; i += 1) {
      const texto = Array.from({ length: 10 + sorteia(30) }, () => letras[sorteia(letras.length)]).join("");
      const esperado = cobertura(texto, REFERENCIA);
      if (esperado.includes("X")) comEndereco += 1;
      expect(cobertura(texto, buildPiiPatterns().email!), JSON.stringify(texto)).toBe(esperado);
    }
    expect(comEndereco).toBeGreaterThan(1_000);
  });

  it.each([
    ["sequência sem arroba", (n: number) => "a".repeat(n)],
    ["sequência com arroba e sem domínio", (n: number) => `${"a".repeat(n)}@`],
    ["domínio sem terminação", (n: number) => `ana@${"a".repeat(n)}`],
    ["muitos arrobas", (n: number) => "a@".repeat(n / 2)],
    ["muitos pontos", (n: number) => `ana@${"a.".repeat(n / 2)}`],
    ["endereço seguido de sequência", (n: number) => `ana@example.com${"1".repeat(n)}`],
    ["endereços colados", (n: number) => "a@b.cc1".repeat(n / 7)],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear((t) => anonymize(t), texto);
    esperaCrescimentoLinear((t) => detectResidualPii(t), texto);
  });
});

describe("faixa de investimento do formulário", () => {
  const revisao = (hoje: string) =>
    avaliarRevisaoHumana({
      customFields: { current_marketing_investment: hoje, viable_investment_range: "Até R$ 2 mil" },
      phoneNormalizado: "+5515988887777",
      consentGranted: true,
      consentPerguntado: true,
      contatoExistente: null,
      nomeDoEnvio: "Maria Exemplo",
    });

  it("lê o valor no fim de uma resposta comprida", () => {
    expect(revisao(`${"Hoje varia bastante por mês. ".repeat(50)}Até R$ 15 mil`)).toBe(
      "incoerencia_investimento",
    );
  });

  it("o custo não acompanha um texto que não é faixa", () => {
    esperaCrescimentoLinear(revisao, (n) => "9".repeat(n));
    expect(() => revisao("1mil".repeat(250_000))).not.toThrow();
  });
});

describe("número digitado no menu de atendimento", () => {
  const menu = { ativa: true, boas_vindas: "Olá", opcoes: [{ rotulo: "A" }, { rotulo: "B" }] } as unknown as MenuSemIa;

  it.each(["2", "2.", "2)", "2-", "2:", " 2 ", "2 .", " 2 ) ", `2${" ".repeat(5_000)})`])("aceita %j", (texto) => {
    expect(opcaoPeloNumero(menu, texto)?.rotulo).toBe("B");
  });

  it.each(["", "2..", "2 a", "a2", "222", "3", "2 2"])("não aceita %j", (texto) => {
    expect(opcaoPeloNumero(menu, texto)).toBeNull();
  });

  it("o custo acompanha o tamanho", () => {
    esperaCrescimentoLinear((t) => opcaoPeloNumero(menu, t), (n) => `2${" ".repeat(n)}x`);
  });
});

describe("identificador do perfil na rede social", () => {
  it("lê o perfil de um link com muitos parâmetros", () => {
    const link = `https://www.instagram.com/Fulano/?${"utm_source=anuncio&".repeat(90)}`;
    expect(link.length).toBeGreaterThan(1_500);
    expect(normalizarIdentificador("instagram", link)).toBe("fulano");
  });

  it.each([
    ["barras", (n: number) => `${"/".repeat(n)}x`],
    ["cerquilhas antes de outra linha", (n: number) => `${"#".repeat(n)}\nx`],
  ])("o custo não acompanha um texto que não é link: %s", (_caso, texto) => {
    esperaCrescimentoLinear((t) => normalizarIdentificador("facebook", t), texto);
  });
});

describe("tamanho da palavra-chave do agente ao salvar", () => {
  const gatilho = versionCreateSchema.shape.trigger_config;
  const salvar = (keyword_regex: string) => gatilho.safeParse({ filters: { keyword_regex } }).success;

  it("aceita uma lista comprida de palavras e recusa o que passa do teto", () => {
    expect(salvar("orçamento|pedido|entrega|".repeat(400))).toBe(true);
    expect(salvar("a".repeat(20_001))).toBe(false);
  });
});
