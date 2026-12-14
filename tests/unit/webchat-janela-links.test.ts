/**
 * `partesComLinks` (`public/webchat-janela.js`): quais pedaços do texto de uma resposta viram
 * link na janela do chat no site.
 *
 * A janela mostra texto que veio de fora dela (resposta do atendente ou da IA, saudação). A
 * função é pura e é a única que decide o que pode virar `<a>`; quem desenha só cria o elemento
 * para o que ela marcou como link. Os casos hostis estão aqui, em tabela.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

type Parte = { tipo: "texto" | "link"; valor: string };

interface Modulo {
  partesComLinks: (texto: unknown) => Parte[];
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const modulo = createRequire(CAMINHO)(CAMINHO) as Modulo;

const links = (texto: string): string[] =>
  modulo
    .partesComLinks(texto)
    .filter((p) => p.tipo === "link")
    .map((p) => p.valor);

describe("partesComLinks: o que vira link", () => {
  it.each<[string, string, string[]]>([
    ["https simples", "veja https://loja.example.com", ["https://loja.example.com"]],
    ["http simples", "veja http://loja.example.com/a", ["http://loja.example.com/a"]],
    ["esquema em maiúsculas", "HTTPS://LOJA.EXAMPLE.COM/A", ["HTTPS://LOJA.EXAMPLE.COM/A"]],
    ["com caminho, consulta e fragmento", "https://loja.example.com/p/1?cor=azul&t=2#fotos", [
      "https://loja.example.com/p/1?cor=azul&t=2#fotos",
    ]],
    ["com porta", "https://loja.example.com:8443/a", ["https://loja.example.com:8443/a"]],
    ["dois endereços", "https://a.example.com e https://b.example.com", [
      "https://a.example.com",
      "https://b.example.com",
    ]],
    ["um por linha", "https://a.example.com\nhttps://b.example.com", [
      "https://a.example.com",
      "https://b.example.com",
    ]],
    ["o texto é só o endereço", "https://loja.example.com", ["https://loja.example.com"]],
    ["colado depois de dois-pontos", "site:https://loja.example.com", ["https://loja.example.com"]],
    ["host com acento (IDN)", "https://pão.example.com/a", ["https://pão.example.com/a"]],
  ])("%s", (_nome, texto, esperado) => {
    expect(links(texto)).toEqual(esperado);
  });
});

describe("partesComLinks: pontuação da frase fica fora do link", () => {
  it.each<[string, string, string]>([
    ["ponto final", "Acesse https://loja.example.com/a.", "https://loja.example.com/a"],
    ["vírgula", "Em https://loja.example.com/a, você acha.", "https://loja.example.com/a"],
    ["interrogação", "Já viu https://loja.example.com/a?", "https://loja.example.com/a"],
    ["exclamação", "Olha https://loja.example.com/a!", "https://loja.example.com/a"],
    ["ponto e vírgula", "https://loja.example.com/a; depois volte", "https://loja.example.com/a"],
    ["dois-pontos", "https://loja.example.com/a: é ali", "https://loja.example.com/a"],
    ["reticências", "https://loja.example.com/a...", "https://loja.example.com/a"],
    ["reticência unicode", "https://loja.example.com/a…", "https://loja.example.com/a"],
    ["várias seguidas", "https://loja.example.com/a?!.", "https://loja.example.com/a"],
    ["parêntese da frase", "(veja https://loja.example.com/a)", "https://loja.example.com/a"],
    ["parêntese e ponto", "(veja https://loja.example.com/a).", "https://loja.example.com/a"],
    ["colchete da frase", "[https://loja.example.com/a]", "https://loja.example.com/a"],
    ["aspas depois", 'o link "https://loja.example.com/a" é esse', "https://loja.example.com/a"],
    ["negrito de markdown", "**https://loja.example.com/a**", "https://loja.example.com/a"],
    ["sinal de menor depois", "https://loja.example.com/a<fim", "https://loja.example.com/a"],
  ])("%s", (_nome, texto, esperado) => {
    expect(links(texto)).toEqual([esperado]);
  });

  it.each<[string, string, string]>([
    ["parênteses que abrem e fecham no endereço", "https://pt.example.org/wiki/Foo_(bar)", "https://pt.example.org/wiki/Foo_(bar)"],
    ["o mesmo, dentro de parênteses da frase", "(https://pt.example.org/wiki/Foo_(bar))", "https://pt.example.org/wiki/Foo_(bar)"],
    ["o mesmo, com ponto final", "Leia https://pt.example.org/wiki/Foo_(bar).", "https://pt.example.org/wiki/Foo_(bar)"],
    ["ponto no meio do caminho fica", "https://loja.example.com/arquivo.pdf", "https://loja.example.com/arquivo.pdf"],
    ["sublinhado no fim fica: faz parte do endereço", "https://a.example/a_b_", "https://a.example/a_b_"],
    ["sublinhado no fim, seguido de ponto da frase", "Veja https://a.example/a_b_.", "https://a.example/a_b_"],
    ["sublinhado no meio fica", "https://a.example/a_b_c", "https://a.example/a_b_c"],
    ["asterisco no MEIO fica, o do fim sai", "https://a.example/x*negrito*", "https://a.example/x*negrito"],
    ["dois asteriscos no fim saem", "https://a.example/x**", "https://a.example/x"],
    ["til no meio fica", "https://a.example/~usuario/pagina", "https://a.example/~usuario/pagina"],
    ["interrogação da consulta fica", "https://loja.example.com/a?b=1", "https://loja.example.com/a?b=1"],
  ])("mantém o que é do endereço: %s", (_nome, texto, esperado) => {
    expect(links(texto)).toEqual([esperado]);
  });
});

describe("partesComLinks: o que NÃO vira link", () => {
  it.each<[string, string]>([
    ["javascript:", "javascript:alert(1)"],
    ["javascript: com barras", "javascript://loja.example.com/%0aalert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["vbscript:", "vbscript:msgbox(1)"],
    ["file:", "file:///etc/passwd"],
    ["ftp:", "ftp://loja.example.com/a"],
    ["www sem esquema", "www.loja.example.com"],
    ["domínio sem esquema", "loja.example.com/a"],
    ["e-mail", "contato@loja.example.com"],
    ["só o esquema", "https://"],
    ["esquema e pontuação", "https://."],
    ["usuário e senha no endereço", "https://usuario:senha@loja.example.com/a"],
    ["host disfarçado por usuário", "https://banco.example.com@outro.example.net/entrar"],
    ["marca de direção no endereço", "https://loja.example.com/‮gpj.exe"],
    ["marcação de script", "<script>alert(1)</script>"],
    ["âncora com javascript", '<a href="javascript:alert(1)">clique</a>'],
    ["imagem com onerror", "<img src=x onerror=alert(1)>"],
    ["texto comum", "Olá! Como posso ajudar?"],
    ["vazio", ""],
  ])("%s", (_nome, texto) => {
    expect(links(texto)).toEqual([]);
  });

  it.each([null, undefined, 5, {}, []])("entrada que não é texto (%j) devolve lista vazia", (entrada) => {
    expect(modulo.partesComLinks(entrada)).toEqual([]);
  });

  it("endereço acima de 2.000 caracteres fica como texto", () => {
    expect(links("https://loja.example.com/" + "a".repeat(2000))).toEqual([]);
  });
});

describe("partesComLinks: o texto não muda", () => {
  it.each([
    "Veja em https://loja.example.com/produto?id=1. Qualquer dúvida, chame.",
    "(https://pt.example.org/wiki/Foo_(bar)).",
    "<script>alert(1)</script> https://loja.example.com/a <b>fim</b>",
    "javascript:alert(1)//https://loja.example.com/a",
    "https://usuario:senha@loja.example.com/a e https://loja.example.com/b",
    "  espaços   e\n\nlinhas\thttps://loja.example.com  ",
    "sem link nenhum",
  ])("a soma dos pedaços é o texto original: %j", (texto) => {
    expect(
      modulo
        .partesComLinks(texto)
        .map((p) => p.valor)
        .join(""),
    ).toBe(texto);
  });

  it("separa o texto antes, o link e o texto depois, na ordem", () => {
    expect(modulo.partesComLinks("antes https://loja.example.com/a, depois")).toEqual([
      { tipo: "texto", valor: "antes " },
      { tipo: "link", valor: "https://loja.example.com/a" },
      { tipo: "texto", valor: ", depois" },
    ]);
  });

  it("marcação em volta do endereço fica no texto, fora do link", () => {
    expect(modulo.partesComLinks('<a href="https://loja.example.com/a">clique</a>')).toEqual([
      { tipo: "texto", valor: '<a href="' },
      { tipo: "link", valor: "https://loja.example.com/a" },
      { tipo: "texto", valor: '">clique</a>' },
    ]);
  });

  it("depois de javascript:, só o endereço http que vem em seguida vira link", () => {
    expect(modulo.partesComLinks("javascript:alert(1)//https://loja.example.com/a")).toEqual([
      { tipo: "texto", valor: "javascript:alert(1)//" },
      { tipo: "link", valor: "https://loja.example.com/a" },
    ]);
  });

  it("chamadas seguidas dão o mesmo resultado (a busca não guarda posição entre chamadas)", () => {
    const texto = "a https://loja.example.com b";
    expect(modulo.partesComLinks(texto)).toEqual(modulo.partesComLinks(texto));
    expect(links(texto)).toEqual(["https://loja.example.com"]);
  });
});

describe("partesComLinks: trabalho limitado (tempo linear)", () => {
  /** Roda e devolve o resultado com o tempo gasto, em milissegundos. */
  function medir<T>(fn: () => T): { valor: T; ms: number } {
    const inicio = performance.now();
    const valor = fn();
    return { valor, ms: performance.now() - inicio };
  }

  // Com o corte que recontava os parênteses a cada caractere, cada um destes textos levava mais
  // de um segundo (quadrático). Linear, leva milissegundos; o teto de 300 ms é folga para
  // máquina carregada, e ainda fica uma ordem de grandeza abaixo do que travava.
  it.each<[string, string, string[]]>([
    ["endereço seguido de vinte mil parênteses", "https://a.b/" + ")".repeat(20000), ["https://a.b/"]],
    ["endereço seguido de vinte mil colchetes e chaves", "https://a.b/" + "]}".repeat(10000), ["https://a.b/"]],
    ["endereço seguido de vinte mil pontos", "https://a.b/x" + ".".repeat(20000), ["https://a.b/x"]],
    ["endereço seguido de vinte mil asteriscos", "https://a.b/x" + "*".repeat(20000), ["https://a.b/x"]],
    ["vinte mil parênteses abertos e depois fechados (endereço longo demais: fica texto)", "https://a.b/" + "(".repeat(10000) + ")".repeat(10000), []],
    ["dois mil endereços, cada um com dez parênteses", ("https://a.b/c" + ")".repeat(10) + " ").repeat(2000), Array.from({ length: 2000 }, () => "https://a.b/c")],
    ["vinte mil esquemas colados, sem host", "https://".repeat(20000), []],
  ])("%s", (_nome, texto, esperado) => {
    const { valor, ms } = medir(() => modulo.partesComLinks(texto));
    expect(valor.filter((p) => p.tipo === "link").map((p) => p.valor)).toEqual(esperado);
    expect(valor.map((p) => p.valor).join("")).toBe(texto);
    expect(ms).toBeLessThan(300);
  });
});
