/**
 * `separarOpcoes` (`public/webchat-janela.js`): os botões de opção que uma mensagem recebida
 * pede, e o texto que sobra para o balão.
 *
 * O formato é uma ou mais linhas `[[Rótulo]]` no FIM da mensagem, uma por linha. A função é
 * pura e é só de exibição: a mensagem gravada na conversa continua com os marcadores. A regra
 * que a tabela trava: o bloco do fim vale INTEIRO ou não vale. Fora dos limites, a mensagem
 * aparece como veio.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

interface Modulo {
  separarOpcoes: (texto: unknown) => { texto: string; opcoes: string[] };
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const modulo = createRequire(CAMINHO)(CAMINHO) as Modulo;

const nove = Array.from({ length: 9 }, (_, i) => `[[Opção ${i + 1}]]`).join("\n");
const oito = Array.from({ length: 8 }, (_, i) => `[[Opção ${i + 1}]]`).join("\n");

describe("separarOpcoes: vira botão", () => {
  it.each<[string, string, string, string[]]>([
    ["um botão no fim", "Posso ajudar?\n[[Sim]]", "Posso ajudar?", ["Sim"]],
    ["três botões, na ordem", "Qual assunto?\n[[Orçamento]]\n[[Suporte]]\n[[Outro]]", "Qual assunto?", [
      "Orçamento",
      "Suporte",
      "Outro",
    ]],
    ["linha em branco antes do bloco", "Qual assunto?\n\n[[Orçamento]]\n[[Suporte]]", "Qual assunto?", [
      "Orçamento",
      "Suporte",
    ]],
    ["linha em branco entre os botões", "Qual?\n[[A]]\n\n[[B]]", "Qual?", ["A", "B"]],
    ["linhas em branco e espaços depois do bloco", "Qual?\n[[A]]\n[[B]]\n  \n", "Qual?", ["A", "B"]],
    ["espaço em volta da linha e do rótulo", "Qual?\n   [[  Sim  ]]  ", "Qual?", ["Sim"]],
    ["quebra de linha do Windows", "Qual?\r\n[[Sim]]\r\n[[Não]]", "Qual?", ["Sim", "Não"]],
    ["texto de várias linhas antes", "Linha 1\nLinha 2\n\nLinha 3\n[[Ok]]", "Linha 1\nLinha 2\n\nLinha 3", ["Ok"]],
    ["mensagem só com botões", "[[Sim]]\n[[Não]]", "", ["Sim", "Não"]],
    ["exatamente oito botões", "Escolha\n" + oito, "Escolha", [
      "Opção 1",
      "Opção 2",
      "Opção 3",
      "Opção 4",
      "Opção 5",
      "Opção 6",
      "Opção 7",
      "Opção 8",
    ]],
    ["rótulo com exatamente 60 caracteres", "Escolha\n[[" + "a".repeat(60) + "]]", "Escolha", ["a".repeat(60)]],
    ["rótulo com um colchete solto", "Escolha\n[[Plano [básico]]]", "Escolha", ["Plano [básico]"]],
    ["rótulo com marcação: fica como texto do rótulo", "Escolha\n[[<script>alert(1)</script>]]", "Escolha", [
      "<script>alert(1)</script>",
    ]],
    ["rótulo com endereço", "Escolha\n[[https://loja.example.com]]", "Escolha", ["https://loja.example.com"]],
    ["rótulos repetidos ficam os dois", "Escolha\n[[Sim]]\n[[Sim]]", "Escolha", ["Sim", "Sim"]],
    ["marcador no meio E bloco no fim: só o do fim vira botão", "Diga [[assim]] no meio\n[[Sim]]", "Diga [[assim]] no meio", [
      "Sim",
    ]],
    ["linha sem fechar antes do bloco fica no texto", "Escolha\n[[Sim\n[[Não]]", "Escolha\n[[Sim", ["Não"]],
  ])("%s", (_nome, entrada, texto, opcoes) => {
    expect(modulo.separarOpcoes(entrada)).toEqual({ texto, opcoes });
  });
});

describe("separarOpcoes: não vira botão, e o texto sai como veio", () => {
  it.each<[string, string]>([
    ["texto comum", "Olá! Como posso ajudar?"],
    ["marcador no meio do texto", "Responda [[Sim]] ou [[Não]] por favor"],
    ["marcador no fim da linha, depois de texto", "Posso ajudar? [[Sim]]"],
    ["linha de marcador no meio, com texto depois", "Escolha\n[[Sim]]\nou escreva sua dúvida"],
    ["marcador sem fechar", "Escolha\n[[Sim"],
    ["marcador sem abrir", "Escolha\nSim]]"],
    ["um colchete só", "Escolha\n[Sim]"],
    ["rótulo vazio", "Escolha\n[[]]"],
    ["rótulo só de espaços", "Escolha\n[[   ]]"],
    ["um rótulo vazio no meio de bons", "Escolha\n[[Sim]]\n[[ ]]\n[[Não]]"],
    ["rótulo com 61 caracteres", "Escolha\n[[" + "a".repeat(61) + "]]"],
    ["um rótulo longo demais entre bons", "Escolha\n[[Sim]]\n[[" + "a".repeat(61) + "]]"],
    ["nove botões", "Escolha\n" + nove],
    ["dois marcadores na mesma linha", "Escolha\n[[Sim]] [[Não]]"],
    ["dois marcadores colados", "Escolha\n[[Sim]][[Não]]"],
    ["marcador aninhado", "Escolha\n[[a [[b]] c]]"],
    ["texto depois do marcador na mesma linha", "Escolha\n[[Sim]] obrigado"],
    ["vazio", ""],
    ["só espaços", "   \n  "],
    ["rótulo com inversão de direção (U+202E)", "Escolha\n[[Sim \u202Eoãn]]"],
    ["rótulo com isolamento de direção (U+2066)", "Escolha\n[[\u2066Sim\u2069]]"],
    ["rótulo com marca direita-esquerda (U+200F)", "Escolha\n[[Sim\u200F]]"],
    ["rótulo com marca árabe de direção (U+061C)", "Escolha\n[[Sim\u061C]]"],
    ["rótulo com tabulação no meio", "Escolha\n[[Sim\tNão]]"],
    ["rótulo com caractere nulo", "Escolha\n[[Sim\u0000]]"],
    ["rótulo com controle C1 (U+0085)", "Escolha\n[[Sim\u0085Não]]"],
    ["um rótulo com direção invertida entre bons", "Escolha\n[[Sim]]\n[[N\u202Eão]]\n[[Talvez]]"],
  ])("%s", (_nome, entrada) => {
    expect(modulo.separarOpcoes(entrada)).toEqual({ texto: entrada, opcoes: [] });
  });

  it("emoji composto (com a liga U+200D) continua valendo como rótulo", () => {
    expect(modulo.separarOpcoes("Escolha\n[[Família 👨‍👩‍👧]]")).toEqual({
      texto: "Escolha",
      opcoes: ["Família 👨‍👩‍👧"],
    });
  });

  it.each([null, undefined, 5, {}, ["[[Sim]]"]])("entrada que não é texto (%j) devolve vazio", (entrada) => {
    expect(modulo.separarOpcoes(entrada)).toEqual({ texto: "", opcoes: [] });
  });
});
