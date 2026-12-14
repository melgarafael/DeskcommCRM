/**
 * `separarCartoes` (`public/webchat-janela.js`): quais LINHAS do texto de uma resposta viram
 * cartão de link na janela do chat com tema.
 *
 * Vira cartão a linha que é só um endereço http(s) seguro (a mesma régua dos links do balão).
 * Endereço no meio de uma frase não é cartão. A função é pura; quem desenha só cria o cartão
 * para o que ela marcou. Os casos hostis estão aqui, em tabela.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

type Trecho =
  | { tipo: "texto"; valor: string }
  | { tipo: "cartao"; endereco: string; titulo: string; caminho: string; whatsapp: boolean };

interface Modulo {
  separarCartoes: (texto: unknown) => Trecho[];
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const modulo = createRequire(CAMINHO)(CAMINHO) as Modulo;

const cartoes = (texto: string) => modulo.separarCartoes(texto).filter((t) => t.tipo === "cartao");

describe("separarCartoes: a linha que é só um endereço vira cartão", () => {
  it.each<[string, string, { endereco: string; titulo: string; caminho: string; whatsapp: boolean }]>([
    [
      "endereço com caminho",
      "https://www.loja.example.com/produtos/tintas",
      { endereco: "https://www.loja.example.com/produtos/tintas", titulo: "loja.example.com", caminho: "/produtos/tintas", whatsapp: false },
    ],
    ["só o host", "https://loja.example.com", { endereco: "https://loja.example.com", titulo: "loja.example.com", caminho: "", whatsapp: false }],
    ["host com barra final", "https://loja.example.com/", { endereco: "https://loja.example.com/", titulo: "loja.example.com", caminho: "", whatsapp: false }],
    ["http", "http://loja.example.com/a", { endereco: "http://loja.example.com/a", titulo: "loja.example.com", caminho: "/a", whatsapp: false }],
    ["com consulta", "https://loja.example.com/busca?q=tinta", { endereco: "https://loja.example.com/busca?q=tinta", titulo: "loja.example.com", caminho: "/busca?q=tinta", whatsapp: false }],
    ["espaço em volta da linha", "   https://loja.example.com/a   ", { endereco: "https://loja.example.com/a", titulo: "loja.example.com", caminho: "/a", whatsapp: false }],
    ["ponto final da frase colado", "https://loja.example.com/a.", { endereco: "https://loja.example.com/a", titulo: "loja.example.com", caminho: "/a", whatsapp: false }],
    ["host em maiúsculas", "https://WWW.LOJA.EXAMPLE.COM/A", { endereco: "https://WWW.LOJA.EXAMPLE.COM/A", titulo: "loja.example.com", caminho: "/A", whatsapp: false }],
    ["wa.me", "https://wa.me/5511999990000", { endereco: "https://wa.me/5511999990000", titulo: "WhatsApp", caminho: "", whatsapp: true }],
    [
      "api.whatsapp.com",
      "https://api.whatsapp.com/send?phone=5511999990000",
      { endereco: "https://api.whatsapp.com/send?phone=5511999990000", titulo: "WhatsApp", caminho: "", whatsapp: true },
    ],
  ])("%s", (_nome, linha, esperado) => {
    expect(modulo.separarCartoes(linha)).toEqual([{ tipo: "cartao", ...esperado }]);
  });

  it("caminho comprido é encurtado com reticência, e o endereço do cartão continua inteiro", () => {
    const endereco = "https://loja.example.com/" + "a".repeat(80);
    const [cartao] = cartoes(endereco) as Array<Extract<Trecho, { tipo: "cartao" }>>;
    expect(cartao!.endereco).toBe(endereco);
    expect(cartao!.caminho).toHaveLength(40);
    expect(cartao!.caminho.endsWith("…")).toBe(true);
  });

  it("host parecido com o do WhatsApp não ganha o botão verde", () => {
    for (const linha of ["https://wa.me.example.com/x", "https://falso-wa.me/x", "https://example.com/wa.me"]) {
      expect((cartoes(linha)[0] as { whatsapp: boolean }).whatsapp).toBe(false);
    }
  });
});

describe("separarCartoes: texto em volta, na ordem", () => {
  it("texto antes, cartão, texto depois", () => {
    expect(modulo.separarCartoes("A loja é esta:\nhttps://loja.example.com/a\nQualquer dúvida, chame.")).toEqual([
      { tipo: "texto", valor: "A loja é esta:" },
      { tipo: "cartao", endereco: "https://loja.example.com/a", titulo: "loja.example.com", caminho: "/a", whatsapp: false },
      { tipo: "texto", valor: "Qualquer dúvida, chame." },
    ]);
  });

  it("dois cartões seguidos, com linha em branco no meio: sem trecho de texto vazio entre eles", () => {
    expect(modulo.separarCartoes("Veja:\n\nhttps://a.example.com/x\n\nhttps://b.example.com/y\n").map((t) => t.tipo)).toEqual([
      "texto",
      "cartao",
      "cartao",
    ]);
  });

  it("o texto de várias linhas entre cartões mantém as quebras de linha de dentro", () => {
    const trechos = modulo.separarCartoes("Linha 1\nLinha 2\nhttps://a.example.com/x\nLinha 3\n\nLinha 4");
    expect(trechos[0]).toEqual({ tipo: "texto", valor: "Linha 1\nLinha 2" });
    expect(trechos[2]).toEqual({ tipo: "texto", valor: "Linha 3\n\nLinha 4" });
  });

  it("quebra de linha do Windows", () => {
    expect(modulo.separarCartoes("Veja:\r\nhttps://a.example.com/x\r\nFim").map((t) => t.tipo)).toEqual([
      "texto",
      "cartao",
      "texto",
    ]);
  });
});

describe("separarCartoes: o que NÃO vira cartão, e o texto volta como veio", () => {
  it.each<[string, string]>([
    ["texto comum", "Olá! Como posso ajudar?"],
    ["endereço no meio da frase", "Veja em https://loja.example.com/a e me diga."],
    ["endereço no fim da frase, na mesma linha", "A loja é https://loja.example.com/a"],
    ["dois endereços na mesma linha", "https://a.example.com/x https://b.example.com/y"],
    ["javascript:", "javascript:alert(1)"],
    ["javascript: com barras", "javascript://loja.example.com/%0aalert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["ftp:", "ftp://loja.example.com/a"],
    ["www sem esquema", "www.loja.example.com"],
    ["usuário e senha no endereço", "https://usuario:senha@loja.example.com/a"],
    ["host disfarçado por usuário", "https://banco.example.com@outro.example.net/entrar"],
    ["marca de direção no endereço", "https://loja.example.com/‮gpj.exe"],
    ["só o esquema", "https://"],
    ["marcação com endereço dentro", '<a href="https://loja.example.com/a">clique</a>'],
    ["marcador de botão com endereço", "[[https://loja.example.com/a]]"],
    ["endereço acima de 2.000 caracteres", "https://loja.example.com/" + "a".repeat(2000)],
    ["vazio", ""],
    ["só espaços e linhas", "  \n  \n"],
  ])("%s", (_nome, texto) => {
    expect(modulo.separarCartoes(texto)).toEqual([{ tipo: "texto", valor: texto }]);
  });

  it.each([null, undefined, 5, {}, ["https://loja.example.com"]])(
    "entrada que não é texto (%j) devolve um trecho de texto vazio",
    (entrada) => {
      expect(modulo.separarCartoes(entrada)).toEqual([{ tipo: "texto", valor: "" }]);
    },
  );

  it("linha hostil ao lado de um endereço bom: só o bom vira cartão, e a hostil fica no texto", () => {
    const trechos = modulo.separarCartoes("javascript:alert(1)\nhttps://loja.example.com/a\n<script>alert(1)</script>");
    expect(trechos.map((t) => t.tipo)).toEqual(["texto", "cartao", "texto"]);
    expect(trechos[0]).toEqual({ tipo: "texto", valor: "javascript:alert(1)" });
    expect(trechos[2]).toEqual({ tipo: "texto", valor: "<script>alert(1)</script>" });
  });

  it("trabalho limitado: vinte mil linhas de endereço seguido de parênteses não travam", () => {
    const texto = ("https://a.b/c" + ")".repeat(50) + "\n").repeat(2000);
    const inicio = performance.now();
    const trechos = modulo.separarCartoes(texto);
    expect(performance.now() - inicio).toBeLessThan(500);
    expect(trechos.filter((t) => t.tipo === "cartao")).toHaveLength(2000);
  });
});
