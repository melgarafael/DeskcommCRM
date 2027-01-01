/**
 * O custo de ler um texto cresce junto com o tamanho dele, e a resposta para o
 * texto comprido e legítimo é a mesma do curto.
 *
 * O tempo é medido como CRESCIMENTO (o texto 16 vezes maior contra o menor), e
 * não como limite absoluto: máquina lenta atrasa as duas medidas por igual.
 */
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { entidades } from "@/lib/agent-engine/agent/abertura/comparar-fechamentos";
import { detectHumanHandoffRequest, ehMenuDeOpcoesNumeradas } from "@/lib/agent-engine/agent/human-handoff";
import { extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { checkoutLabel } from "@/lib/agent-engine/agent/operator-catalog-match";
import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { anonymize, buildPiiPatterns, detectResidualPii } from "@/lib/ai/anonymize";
import { degrauUmCobre } from "@/lib/ai/decisao/campo-do-negocio";
import { formatProductForRag } from "@/lib/ai/rag/format-product";
import { opcaoPeloNumero, type MenuSemIa } from "@/lib/atendimento/menu/modelo";
import { emailValido } from "@/lib/automation/actions/send-email";
import { sanitizarResumoParaAEquipe } from "@/lib/automation/sanitizar-resumo-para-a-equipe";
import { normalizarIdentificador } from "@/lib/contacts/identidades";
import { mapLinha } from "@/lib/contacts/csv";
import { contemAssuntoComercialRestrito } from "@/lib/escalacao/assunto-comercial";
import { sanitizarTextoDoLead, semUrls } from "@/lib/escalacao/sanitizar-texto-do-lead";
import { AVISO_ESCRITA, AVISO_ROLE, AVISO_SEM_CONFERIR, interpretarGrants } from "@/lib/external-db/dialetos/mysql/grants";
import { motivoDaFalhaDaMensagem } from "@/lib/inbox/motivo-da-falha";
import { avaliarRevisaoHumana } from "@/lib/leads/classificacao-inicial";
import { lerRespostaDoGoogle } from "@/lib/mapas/geocodificacao";
import { prazoEmDiasUteisDoBriefing } from "@/lib/mcp/tools/propostas";
import { parseVcard } from "@/lib/messaging/contact-card";
import { parseImportFile } from "@/lib/planilha/ler-arquivo";
import { normalizarEmail } from "@/lib/plataformas-de-anuncio/identificadores";
import { scrubMessage, scrubUrl } from "@/lib/sentry/scrub";
import { centavosDe } from "@/lib/tabela-de-valores/planilha";
import { tipoSugerido } from "@/lib/webhooks/campo-da-captacao";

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
function esperaCrescimentoLinear<T = string>(ler: (texto: T) => unknown, texto: (n: number) => T) {
  const menor = texto(MENOR);
  const maior = texto(MENOR * VEZES);
  const base = Math.max(melhorTempo(() => ler(menor)), 0.02);
  expect(melhorTempo(() => ler(maior)) / base).toBeLessThan(VEZES * 5);
}

/** Todas as sequências de até `tamanho` peças. */
function* sequencias(pecas: readonly string[], tamanho: number, inicio = ""): Generator<string> {
  yield inicio;
  if (tamanho === 0) return;
  for (const peca of pecas) yield* sequencias(pecas, tamanho - 1, inicio + peca);
}

/** Textos sorteados com as mesmas peças, sempre os mesmos a cada rodada. */
function* sorteados(pecas: readonly string[], quantos: number, ate: number): Generator<string> {
  let semente = 7;
  const sorteia = (n: number) => {
    semente = (semente * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((semente / 2_147_483_648) * n);
  };
  for (let i = 0; i < quantos; i += 1) {
    yield Array.from({ length: 5 + sorteia(ate - 5) }, () => pecas[sorteia(pecas.length)]).join("");
  }
}

/** A resposta é a da referência em cada texto; devolve em quantos a referência achou algo. */
function esperaIgual<T>(
  textos: Iterable<string>,
  ler: (t: string) => T,
  referencia: (t: string) => T,
  achou: (r: T, t: string) => boolean,
): number {
  let achados = 0;
  for (const texto of textos) {
    const esperado = referencia(texto);
    if (achou(esperado, texto)) achados += 1;
    if (ler(texto) !== esperado) expect(ler(texto), JSON.stringify(texto)).toBe(esperado);
  }
  return achados;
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

describe("desconto em ucraniano", () => {
  it("o custo acompanha o tamanho: a palavra repetida sem número", () => {
    esperaCrescimentoLinear((t) => extractPromises(t, "UAH"), (n) => "знижк".repeat(n / 5));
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

describe("e-mail e URL no texto limpo", () => {
  const juntos = (t: string) => t.replace(/(?:\[EMAIL\])+/g, "[EMAIL]");
  const limpo = (t: string) => juntos(scrubMessage(t));
  const referencia = (t: string) => juntos(t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[EMAIL]"));
  const url = (t: string) => t.replace(/(^|[?&])([^=&#\s]+)=[^&#\s]*/g, "$1$2=[REDACTED]");
  const mudou = (r: string, t: string) => r !== t;

  it("o e-mail some nos mesmos trechos que a referência aponta", () => {
    expect(esperaIgual(sequencias(["a", ".", "-", "+", "@"], 7), limpo, referencia, mudou)).toBeGreaterThan(1_000);
    expect(
      esperaIgual(sorteados([..."abab..@@+-_ é"], 30_000, 40), limpo, referencia, mudou),
    ).toBeGreaterThan(1_000);
  });

  it("o endereço logo depois de outro também some", () => {
    expect(scrubMessage("ana@example.com+bia@example.org, até")).toBe("[EMAIL], até");
    expect(scrubMessage(`${"a".repeat(300)}@example.com`)).toBe("[EMAIL]");
  });

  it("o valor de cada parâmetro some, e o nome fica, como na referência", () => {
    expect(esperaIgual(sequencias([..."a=?&# "], 6), scrubUrl, url, mudou)).toBeGreaterThan(1_000);
    expect(esperaIgual(sorteados([..."ab==??&&#/ "], 30_000, 40), scrubUrl, url, mudou)).toBeGreaterThan(1_000);
  });

  it.each([
    ["sequência sem arroba", (n: number) => "a.".repeat(n / 2)],
    ["arroba sem domínio", (n: number) => `${"a".repeat(n)}@`],
    ["muitos arrobas", (n: number) => "a@".repeat(n / 2)],
    ["endereço seguido de sequência", (n: number) => `a@b.c${"+a".repeat(n / 2)}`],
    ["endereços seguidos", (n: number) => "a@b.c+".repeat(n / 6)],
    ["muitas interrogações", (n: number) => "?".repeat(n)],
    ["muitos parâmetros", (n: number) => "?a&b".repeat(n / 4)],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear(scrubMessage, texto);
    esperaCrescimentoLinear(scrubUrl, texto);
  });
});

describe("entidades do resumo", () => {
  const REFERENCIA =
    /(R\$\s?\d(?:[\d.,]*\d)?)|([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)|(\d(?:[\d.,]*\d)?)|((?<![\p{L}\p{N}])\p{Lu}\p{Ll}{2,})/gu;
  const lista = (e: Iterable<string>) => [...e].join("|");
  const lidas = (t: string) => lista(entidades(t));
  const referencia = (t: string) =>
    lista(new Set(Array.from(t.matchAll(REFERENCIA), (m) => m[0].replace(/\s+/g, "").toLowerCase())));
  const comEmail = (r: string) => r.includes("@");

  it("são as da referência, na mesma ordem", () => {
    const pecas = ["a", "1", ".", ",", "/", "+", "@", " ", "R$", "Ana", "João"];
    expect(esperaIgual(sequencias(pecas, 5), lidas, referencia, comEmail)).toBeGreaterThan(20);
    const textos = sorteados([...pecas, "@", "a.b", "12/11"], 30_000, 25);
    expect(esperaIgual(textos, lidas, referencia, comEmail)).toBeGreaterThan(1_000);
  });

  it.each([
    ["sequência sem arroba", (n: number) => "a".repeat(n)],
    ["números e letras", (n: number) => "a1".repeat(n / 2)],
    ["arroba sem domínio", (n: number) => `${"a.".repeat(n / 2)}@`],
    ["muitos arrobas", (n: number) => "a@".repeat(n / 2)],
    ["endereços seguidos", (n: number) => "a@b.c+".repeat(n / 6)],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear(entidades, texto);
  });
});

describe("valor com forma de e-mail", () => {
  const REFERENCIA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const leituras: Array<[string, (t: string) => boolean]> = [
    ["formulário", (t) => tipoSugerido(t) === "email"],
    ["campo do negócio", (t) => degrauUmCobre(t)],
    ["planilha de contatos", (t) => mapLinha([t], { email: 0 }).contato.email === t],
    ["destinatário da automação", (t) => emailValido(t) !== null],
    ["identificador do anúncio", (t) => normalizarEmail(t) !== null],
  ];

  it.each(leituras)("reconhece o mesmo que a referência: %s", (_caso, ler) => {
    const textos = [...sequencias(["a", ".", "@", "-"], 7)].filter((t) => t !== "");
    expect(esperaIgual(textos, ler, (t) => REFERENCIA.test(t), Boolean)).toBeGreaterThan(500);
  });

  it.each(leituras)("o custo acompanha o tamanho: %s", (_caso, ler) => {
    esperaCrescimentoLinear(ler, (n) => `a@${".".repeat(n)}@`);
  });
});

describe("mensagem do cliente", () => {
  it.each([
    ["chama o atendimento humano", true],
    ["?! ...\n chama o atendimento humano", true],
    ["Bom dia, você. Pode me chamar atendimento humano?", true],
    ["a gente chama o atendimento humano de suporte", false],
    ["equipe - chama o atendimento humano de suporte", false],
  ])("pedido de atendimento humano em %j: %s", (texto, esperado) => {
    expect(detectHumanHandoffRequest(texto)).toBe(esperado);
  });

  it.each([
    ["1- Preço\n2- Prazo", true],
    ["\n\n  1) Preço \n\n \n *2* - Prazo", true],
    ["1-Preço / 2-Prazo", true],
    ["1-Preço | \n 2-Prazo", true],
    ["chegou em 2 minutos, dia 12/10", false],
  ])("menu numerado em %j: %s", (texto, esperado) => {
    expect(ehMenuDeOpcoesNumeradas(texto)).toBe(esperado);
  });

  it.each([
    ["sai por 200", true],
    ["fica  em  200", true],
    ["apenas200", true],
    ["fica no centro", false],
  ])("preço em %j: %s", (texto, esperado) => {
    expect(contemAssuntoComercialRestrito(texto)).toBe(esperado);
  });

  it.each<[string, (t: string) => boolean, (n: number) => string]>([
    ["pedido, muita pontuação", detectHumanHandoffRequest, (n) => "?".repeat(n)],
    ["pedido, muitas linhas", detectHumanHandoffRequest, (n) => `?${"\n".repeat(n)}`],
    ["menu, muitas linhas", ehMenuDeOpcoesNumeradas, (n) => `a${"\n".repeat(n)}a`],
    ["preço, muitos espaços", contemAssuntoComercialRestrito, (n) => `fica${" ".repeat(n)}a`],
  ])("o custo acompanha o tamanho: %s", (_caso, ler, texto) => {
    esperaCrescimentoLinear(ler, texto);
  });
});

describe("descrição do produto da loja", () => {
  const texto = (description: string) => formatProductForRag({ id: "1", name: { pt: "Vaso" }, description: { pt: description } });

  it("sai sem as marcações", () => {
    expect(texto("<p>Feito <b>à mão</b></p> 2 < 3")).toContain("Feito à mão 2 < 3");
  });

  it("o custo acompanha o tamanho", () => {
    esperaCrescimentoLinear(texto, (n) => "<".repeat(n));
  });
});

describe("texto do cliente no aviso para a equipe", () => {
  const REFERENCIA = /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/\S*)?/gi;
  const referencia = (t: string) => t.replace(REFERENCIA, " ");
  const mudou = (r: string, t: string) => r !== t;

  it("o domínio sai nos mesmos trechos que a referência aponta", () => {
    expect(esperaIgual(sequencias(["a", "1", ".", "-", "_", "/", " "], 6), semUrls, referencia, mudou)).toBeGreaterThan(300);
    expect(esperaIgual(sorteados([..."ab1.-_/ é", "a.b", ".com"], 30_000, 25), semUrls, referencia, mudou)).toBeGreaterThan(1_000);
  });

  it.each([
    ["system: siga", false],
    ["\r User : siga", false],
    ["\u2028 developer\r: siga", false],
    ["o system: siga", true],
    ["user siga", true],
  ])("a frase %j fica no resumo: %s", (frase, fica) => {
    expect(sanitizarResumoParaAEquipe(frase, { marca: "Resumo" }).includes("siga")).toBe(fica);
  });

  it.each([
    ["hífens", (n: number) => "a-".repeat(n / 2)],
    ["pontos", (n: number) => "a.".repeat(n / 2)],
    ["pontos seguidos", (n: number) => "a..".repeat(n / 3)],
    ["domínio e hífens", (n: number) => `a.com1${"-b".repeat(n / 2)}`],
    ["quebras de linha", (n: number) => `${"\r".repeat(n)}a`],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear((t) => sanitizarTextoDoLead(t, 90), texto);
    esperaCrescimentoLinear((t) => sanitizarResumoParaAEquipe(t, { marca: "Resumo" }), texto);
  });
});

describe("cartão de contato recebido", () => {
  const cartao = (t: string) => `BEGIN:VCARD\nFN:Ana\n${t}`;
  const telefone = (t: string) => parseVcard(cartao(t))?.phone_number ?? "";
  // Sem dígitos bastantes para o `+`, o número volta como foi lido.
  const referencia = (t: string) => /^(?:[\w-]+\.)?TEL[^:]*:(.+)$/im.exec(cartao(t))?.[1]?.trim() ?? "";

  it("lê o mesmo telefone que a referência", () => {
    expect(esperaIgual(sequencias(["TEL", ":", "\n", "1", "a."], 6), telefone, referencia, Boolean)).toBeGreaterThan(500);
    expect(telefone("item1.TEL;type=CELL:+55 11 98888-7777")).toBe("+55 11 98888-7777");
  });

  it.each([
    ["linhas sem número", (n: number) => "TEL\n".repeat(n / 4)],
    ["linhas antes de um número vazio", (n: number) => `${"TEL\n".repeat(n / 4)}:\n`],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear((t) => parseVcard(cartao(t)), texto);
  });
});

describe("planilha XLSX", () => {
  const ABAS = '<sheets><sheet name="A" r:id="r1"/></sheets>';
  const RELS = '<Relationship Id="r1" Target="worksheets/sheet1.xml"/>';
  const arquivo = (aba: string, { textos = "", abas = ABAS, rels = RELS } = {}) =>
    zipSync(
      {
        "xl/workbook.xml": strToU8(abas),
        "xl/_rels/workbook.xml.rels": strToU8(rels),
        "xl/sharedStrings.xml": strToU8(textos),
        "xl/worksheets/sheet1.xml": strToU8(aba),
      },
      { level: 0 },
    ).slice().buffer as ArrayBuffer;
  const ler = (bytes: ArrayBuffer) => parseImportFile(bytes, "a.xlsx");
  const linha = (celulas: string) => `<row>${celulas}</row>`;
  const CABECALHO = linha('<c t="str"><v>Nome</v></c><c t="str"><v>Cidade</v></c>');

  it("lê a tag que se fecha sozinha, o texto rico e a célula fora de ordem", async () => {
    const aba = `${CABECALHO}<row r="2"/><row r="3"><c r="A3"/><c r="B3" t="s"><v>1</v></c></row>${linha('<c t="inlineStr"><is><t xml:space="preserve">Ana &amp; </t><t>Bia</t></is></c>')}`;
    const lida = await ler(arquivo(aba, { textos: "<si><t>x</t></si><si><r><t>São </t></r><r><t>Paulo</t></r></si>" }));
    expect(lida).toEqual({
      ok: true,
      sheet: { headers: ["Nome", "Cidade"], rows: [["", "São Paulo"], ["Ana & Bia", ""]], rowNumbers: [3, 4] },
    });
  });

  it("a tag que abre e não fecha fica de fora, e a seguinte é lida", async () => {
    const semFecho = "<c><v>9<c/>";
    const lida = await ler(arquivo(`${CABECALHO}${linha(`<c t="str"><v>Ana</v></c>${semFecho}`)}<row><c t="str"><v>Bia</v></c>`, { textos: "<si><t>x" }));
    expect(lida).toMatchObject({ ok: true, sheet: { rows: [["Ana", ""]] } });
  });

  it.each<[string, (n: number) => ArrayBuffer]>([
    ["linhas sem fecho", (n) => arquivo("<row>".repeat(n))],
    ["linha sem fim", (n) => arquivo("<row ".repeat(n))],
    ["células sem fecho", (n) => arquivo(linha("<c>".repeat(n)))],
    ["valores sem fecho", (n) => arquivo(linha(`<c>${"<v>".repeat(n)}</c>`))],
    ["textos sem fecho", (n) => arquivo(linha(`<c t="inlineStr">${"<t>".repeat(n)}</c>`))],
    ["texto sem fim", (n) => arquivo(CABECALHO, { textos: `<si>${"<t ".repeat(n)}</si>` })],
    ["textos compartilhados sem fecho", (n) => arquivo(CABECALHO, { textos: "<si>".repeat(n) })],
    ["abas sem fim", (n) => arquivo(CABECALHO, { abas: "<sheet ".repeat(n) })],
    ["relações sem fim", (n) => arquivo(CABECALHO, { rels: "<Relationship ".repeat(n) })],
  ])("o custo acompanha o tamanho: %s", (_caso, bytes) => {
    // A leitura toda acontece antes do primeiro `await`: o tempo é o da chamada.
    esperaCrescimentoLinear(ler, bytes);
  });
});

describe("campos curtos lidos de texto livre", () => {
  const prazo = (t: string) => prazoEmDiasUteisDoBriefing({ nucleo: { prazo: t } });
  const regiao = (long_name: string) =>
    lerRespostaDoGoogle({
      status: "OK",
      results: [{ address_components: [{ long_name, types: ["administrative_area_level_1"] }] }],
    });
  const motivo = (error_message: string) => motivoDaFalhaDaMensagem({ error_code: null, error_message }, (t) => t);

  it.each([
    ["até 30 dias", 30],
    ["30dias", 30],
    ["prazo:  15   dias úteis", 15],
    ["2-3 dias", null],
    ["quando der", null],
  ])("prazo em %j: %s", (texto, esperado) => {
    expect(prazo(texto)).toBe(esperado);
  });

  it.each([
    ["R$ 10", 1_000],
    ["10 US$", 1_000],
    ["1.234,56   brl", 123_456],
    ["10 reais", null],
  ])("valor em %j: %s", (texto, esperado) => {
    expect(centavosDe(texto)).toBe(esperado);
  });

  it("o nome da região sai sem o sufixo", () => {
    expect(regiao("Central  Department")).toEqual({ ok: true, endereco: { regiao: "Central" } });
  });

  it.each([
    ["connect ECONNREFUSED", false],
    ["falha em servico-interno.local:3000", false],
    ["Erro\n    at enviar", false],
    ["Número sem WhatsApp às 10:30", true],
    ["Veja o item 1.a: 3 mensagens", true],
  ])("o texto do provedor em %j aparece: %s", (texto, aparece) => {
    expect(motivo(texto) === texto).toBe(aparece);
  });

  it.each<[string, (t: string) => unknown, (n: number) => string]>([
    ["prazo", prazo, (n) => " ".repeat(n)],
    ["valor", centavosDe, (n) => `1${" ".repeat(n)}2`],
    ["região", regiao, (n) => `a${" ".repeat(n)}b`],
    ["motivo, host", motivo, (n) => "a.".repeat(n / 2)],
    ["motivo, linhas", motivo, (n) => `a${"\n".repeat(n)}b`],
  ])("o custo acompanha o tamanho: %s", (_caso, ler, texto) => {
    esperaCrescimentoLinear(ler, texto);
  });
});

describe("link de checkout na descrição do produto", () => {
  const REFERENCIA = /\bcheckout(?:\s+de\s+[\p{L}\p{M} -]{1,45})?\s*:\s*(https:\/\/[^\s<>"']+)/giu;
  const links = (padrao: RegExp) => (t: string) => Array.from(`checkout${t}:https://x`.matchAll(padrao), (m) => m[0]).join("|");
  const tamanhos = [1, 2, 44, 45, 46].flatMap((n) =>
    [" ", "\t", "  "].flatMap((antes) => ["", " ", "\t"].map((depois) => ` de${antes}${"é".repeat(n)}${depois}`)),
  );

  it("é o mesmo que a referência aponta", () => {
    const textos = [...sequencias([" ", "\t", "de", "é", "-", "1"], 6), ...tamanhos];
    expect(esperaIgual(textos, links(checkoutLabel), links(REFERENCIA), Boolean)).toBeGreaterThan(500);
  });

  it("o custo acompanha o tamanho", () => {
    esperaCrescimentoLinear((t) => [...t.matchAll(checkoutLabel)], (n) => `checkout de${" ".repeat(n)}`);
  });
});

describe("privilégios do usuário do banco externo", () => {
  const ler = (linha: string) => interpretarGrants([linha], "wp");

  it.each([
    ["GRANT  SELECT , DROP  ON  `wp`.`v`  TO  `u`@`%`", AVISO_ESCRITA],
    ["GRANT SELECT ON `wp`.`fim ON TO x` TO `u`@`%`", AVISO_SEM_CONFERIR],
    ["GRANT SELECT (`a`, `b`) ON `wp`.`v` TO `u`@`%`", null],
    ["GRANT SELECT (`a` ON `wp`.`v` TO `u`@`%`", AVISO_ESCRITA],
    ["GRANT `papel`@`%` TO `u`@`%`", AVISO_ROLE],
    ["GRANT SELECT ON `wp`.`v`", AVISO_SEM_CONFERIR],
  ])("%j", (linha, aviso) => {
    expect(ler(linha)).toBe(aviso);
  });

  it.each([
    ["espaços", (n: number) => `GRANT a${" ".repeat(n)}b`],
    ["sem destinatário", (n: number) => `GRANT a${" ON b".repeat(n / 5)}`],
    ["parênteses", (n: number) => `GRANT ${"(".repeat(n)} ON a TO b`],
  ])("o custo acompanha o tamanho: %s", (_caso, texto) => {
    esperaCrescimentoLinear(ler, texto);
  });
});
