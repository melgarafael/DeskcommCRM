/**
 * O corte em bolhas (`split_messages`) e os botões de opção do chat no site.
 *
 * A janela desenha botões quando a ÚLTIMA mensagem recebida termina com linhas `[[Rótulo]]`
 * (`separarOpcoes`, em `public/webchat-janela.js`). O corte em bolhas roda antes, no envio do
 * agente, e partia esse bloco: cada marcador numa mensagem, ou o primeiro colado no fim de uma
 * frase. Este teste prende as duas pontas uma à outra: o que `splitIntoBubbles` devolve passa
 * pela função REAL da janela, e os botões têm de sair inteiros, só na última bolha.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { separarBlocoDeOpcoes, splitForSend, splitIntoBubbles } from "@/lib/agent-engine/agent/split-message";

interface Janela {
  separarOpcoes: (texto: unknown) => { texto: string; opcoes: string[] };
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const janela = createRequire(CAMINHO)(CAMINHO) as Janela;

/** Os botões que a janela desenharia para cada bolha, na ordem em que chegam. */
function botoesPorBolha(bolhas: string[]): string[][] {
  return bolhas.map((b) => janela.separarOpcoes(b).opcoes);
}

describe("splitIntoBubbles: o bloco de opções do fim viaja inteiro, na última bolha", () => {
  it.each<[string, string, number, string[]]>([
    [
      "linha em branco entre os marcadores (antes: uma mensagem por marcador)",
      "Qual assunto?\n\n[[Orçamento]]\n\n[[Suporte]]",
      500,
      ["Qual assunto?\n[[Orçamento]]\n[[Suporte]]"],
    ],
    [
      "linha em branco só antes do bloco",
      "Qual assunto?\n\n[[Orçamento]]\n[[Suporte]]",
      500,
      ["Qual assunto?\n[[Orçamento]]\n[[Suporte]]"],
    ],
    ["sem linha em branco", "Qual assunto?\n[[Orçamento]]\n[[Suporte]]", 500, ["Qual assunto?\n[[Orçamento]]\n[[Suporte]]"]],
    [
      "dois parágrafos e o bloco: o bloco fica com o último",
      "Temos duas opções.\n\nQual você prefere?\n\n[[A]]\n[[B]]",
      500,
      ["Temos duas opções.", "Qual você prefere?\n[[A]]\n[[B]]"],
    ],
    ["só o bloco", "[[Sim]]\n[[Não]]", 500, ["[[Sim]]\n[[Não]]"]],
    ["só o bloco, com linhas em branco", "\n[[Sim]]\n\n[[Não]]\n\n", 500, ["[[Sim]]\n[[Não]]"]],
    ["quebra de linha do Windows", "Qual?\r\n\r\n[[Sim]]\r\n[[Não]]", 500, ["Qual?\n[[Sim]]\n[[Não]]"]],
  ])("%s", (_nome, texto, teto, esperado) => {
    expect(splitIntoBubbles(texto, teto)).toEqual(esperado);
  });

  it("parágrafo acima do teto: o marcador não sai colado no fim da frase (antes: `...ajudar? [[Sim]]`)", () => {
    const texto =
      "Esta é uma primeira frase bem comprida para estourar o teto. E esta é a segunda frase. Posso ajudar?\n[[Sim]]\n[[Não]]";
    const bolhas = splitIntoBubbles(texto, 60);
    expect(bolhas.length).toBeGreaterThan(1);
    const ultima = bolhas[bolhas.length - 1]!;
    expect(ultima.endsWith("\n[[Sim]]\n[[Não]]")).toBe(true);
    for (const b of bolhas.slice(0, -1)) expect(b).not.toContain("[[");
    expect(botoesPorBolha(bolhas)).toEqual([...bolhas.slice(0, -1).map(() => []), ["Sim", "Não"]]);
  });

  it("frase única acima do teto (corte por palavra): o bloco mantém uma linha por marcador", () => {
    const texto = `${"palavra ".repeat(30).trim()}\n[[Sim]]\n[[Não]]`;
    const bolhas = splitIntoBubbles(texto, 50);
    expect(bolhas[bolhas.length - 1]!.endsWith("\n[[Sim]]\n[[Não]]")).toBe(true);
    expect(botoesPorBolha(bolhas).pop()).toEqual(["Sim", "Não"]);
  });

  it.each<[string, string]>([
    ["linha em branco entre os marcadores", "Qual assunto?\n\n[[Orçamento]]\n\n[[Suporte]]\n\n[[Outro]]"],
    ["três parágrafos e o bloco", "Oi!\n\nTemos planos.\n\nQual você quer?\n\n[[Básico]]\n[[Completo]]"],
    ["bloco logo depois de uma pergunta", "Posso ajudar?\n[[Sim]]\n[[Não]]"],
    ["só o bloco", "[[Sim]]\n\n[[Não]]"],
  ])("a janela desenha todos os botões, e só na última bolha: %s", (_nome, texto) => {
    const esperados = janela.separarOpcoes(texto.replace(/\n{2,}(?=\[\[)/g, "\n")).opcoes;
    expect(esperados.length).toBeGreaterThan(0);
    const bolhas = splitIntoBubbles(texto, 500);
    const porBolha = botoesPorBolha(bolhas);
    expect(porBolha[porBolha.length - 1]).toEqual(esperados);
    for (const anteriores of porBolha.slice(0, -1)) expect(anteriores).toEqual([]);
  });

  it("com o teto de mensagens do turno (maxBubbles), o bloco continua no fim da última", () => {
    const texto = "Um.\n\nDois.\n\nTrês.\n\nQual?\n\n[[A]]\n\n[[B]]";
    const bolhas = splitForSend(texto, true, 500, 2);
    expect(bolhas).toHaveLength(2);
    expect(botoesPorBolha(bolhas)).toEqual([[], ["A", "B"]]);
  });

  it("com o corte desligado, o texto sai como veio, numa mensagem só", () => {
    const texto = "Qual?\n\n[[A]]\n\n[[B]]";
    expect(splitForSend(texto, false, 500)).toEqual([texto]);
  });
});

describe("splitIntoBubbles: sem bloco de opções no fim, o corte é o de sempre", () => {
  it.each<[string, string, number, string[]]>([
    ["texto comum em parágrafos", "Olá!\n\nComo posso ajudar?", 500, ["Olá!", "Como posso ajudar?"]],
    ["marcador no meio de uma frase", "Responda [[Sim]] ou [[Não]].\n\nObrigado!", 500, ["Responda [[Sim]] ou [[Não]].", "Obrigado!"]],
    [
      "linha de marcador no meio, com texto depois",
      "Escolha:\n\n[[Sim]]\n\nou escreva sua dúvida.",
      500,
      ["Escolha:", "[[Sim]]", "ou escreva sua dúvida."],
    ],
    ["marcador sem fechar no fim", "Escolha\n\n[[Sim", 500, ["Escolha", "[[Sim"]],
    ["um colchete só", "Escolha\n\n[Sim]", 500, ["Escolha", "[Sim]"]],
    ["vazio", "", 500, []],
  ])("%s", (_nome, texto, teto, esperado) => {
    expect(splitIntoBubbles(texto, teto)).toEqual(esperado);
  });
});

describe("separarBlocoDeOpcoes", () => {
  it.each<[string, string, { corpo: string; bloco: string }]>([
    ["sem bloco", "Olá!\n\nTudo bem?", { corpo: "Olá!\n\nTudo bem?", bloco: "" }],
    ["bloco no fim", "Qual?\n\n[[A]]\n\n[[B]]\n", { corpo: "Qual?", bloco: "[[A]]\n[[B]]" }],
    ["só o bloco", "[[A]]\n[[B]]", { corpo: "", bloco: "[[A]]\n[[B]]" }],
    ["marcador no meio não é bloco", "Diga [[A]] agora", { corpo: "Diga [[A]] agora", bloco: "" }],
    ["espaço em volta do marcador some", "Qual?\n   [[A]]  ", { corpo: "Qual?", bloco: "[[A]]" }],
    ["o bloco vai inteiro mesmo acima do limite da janela (quem decide é ela)", `Qual?\n${"[[x]]\n".repeat(12)}`, {
      corpo: "Qual?",
      bloco: Array.from({ length: 12 }, () => "[[x]]").join("\n"),
    }],
  ])("%s", (_nome, texto, esperado) => {
    expect(separarBlocoDeOpcoes(texto)).toEqual(esperado);
  });
});
