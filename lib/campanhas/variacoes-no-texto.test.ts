// @vitest-environment node
/**
 * A26 — variação do texto da campanha: `{olá|oi|e aí}`.
 */
import { describe, expect, it } from "vitest";

import { aplicarVariacoes } from "@/lib/campanhas/variacoes-no-texto";
import { renderizar, renderizarComoNoEnvio } from "@/lib/campanhas/renderizador";

const QUANDO = { agora: new Date("2026-12-19T15:00:00.000Z"), fuso: "America/Sao_Paulo" };

describe("aplicarVariacoes", () => {
  it("escolhe uma das opções, sempre a mesma para a mesma semente", () => {
    const a = aplicarVariacoes("{olá|oi|e aí}, tudo bem?", "dest-1");
    expect(["olá, tudo bem?", "oi, tudo bem?", "e aí, tudo bem?"]).toContain(a);
    for (let i = 0; i < 20; i += 1) expect(aplicarVariacoes("{olá|oi|e aí}, tudo bem?", "dest-1")).toBe(a);
  });

  it("destinatários diferentes se espalham por todas as opções", () => {
    const vistas = new Set<string>();
    for (let i = 0; i < 200; i += 1) vistas.add(aplicarVariacoes("{a|b|c}", `dest-${i}`));
    expect([...vistas].sort()).toEqual(["a", "b", "c"]);
  });

  it("vários grupos no mesmo texto sorteiam cada um por si", () => {
    const saidas = new Set<string>();
    for (let i = 0; i < 200; i += 1) saidas.add(aplicarVariacoes("{a|b} e {x|y}", `d${i}`));
    expect(saidas.size).toBe(4);
  });

  it("sem semente, sorteia (o envio de teste)", () => {
    const vistas = new Set<string>();
    for (let i = 0; i < 200; i += 1) vistas.add(aplicarVariacoes("{a|b}"));
    expect(vistas.size).toBe(2);
  });

  it("apara os espaços em volta de cada opção", () => {
    expect(["olá", "oi"]).toContain(aplicarVariacoes("{ olá | oi }", "x"));
  });

  it.each([
    ["uma opção só", "{oi}"],
    ["opção vazia", "{oi|}"],
    ["só espaço numa opção", "{oi| }"],
    ["quebra de linha dentro", "{oi|\nolá}"],
    ["variável dupla", "{{nome}}"],
    ["texto de reserva da variável", '{{primeiro_nome|"aluno"}}'],
    ["chave tripla", "{{{a|b}}}"],
    ["chave aberta", "{a|b"],
  ])("não varia: %s", (_nome, texto) => {
    expect(aplicarVariacoes(texto, "x")).toBe(texto);
  });

  it("varia ao lado de uma variável sem confundir as duas", () => {
    const r = aplicarVariacoes('{olá|oi} {{primeiro_nome|"aluno"}}!', "x");
    expect(r === 'olá {{primeiro_nome|"aluno"}}!' || r === 'oi {{primeiro_nome|"aluno"}}!').toBe(true);
  });

});

describe("renderizar com variação", () => {
  it("a prévia (sem horário de envio) deixa a chave como veio", () => {
    const r = renderizar("{olá|oi} {{nome}}", { nome: "Ana" });
    expect(r.texto).toBe("{olá|oi} Ana");
  });

  it("no envio sorteia a opção e troca as variáveis", () => {
    const r = renderizar("{olá|oi} {{nome}}", { nome: "Ana" }, QUANDO, "dest-1");
    expect(["olá Ana", "oi Ana"]).toContain(r.texto);
    expect(r.faltando).toEqual([]);
  });

  it("variação escrita no NOME do contato não é lida como variação", () => {
    // A preparação deixa o corpo com o valor blindado; o envio o desblinda só no fim.
    const preparado = renderizar("Oi {{nome}}", { nome: "{João|Zé}" }).texto;
    const enviado = renderizar(preparado, { nome: null }, QUANDO, "dest-1").texto;
    expect(enviado).toBe("Oi {João|Zé}");
  });

  it("o mesmo destinatário recebe a mesma frase nas duas tentativas", () => {
    const a = renderizar("{a|b|c|d}", { nome: null }, QUANDO, "dest-9").texto;
    const b = renderizar("{a|b|c|d}", { nome: null }, QUANDO, "dest-9").texto;
    expect(a).toBe(b);
  });

  it("a variável sem valor continua pulando a pessoa", () => {
    const r = renderizar("{olá|oi} {{nome}}", { nome: null }, QUANDO, "dest-1");
    expect(r.faltando).toEqual(["nome"]);
  });
});

describe("A26 — o dado do contato não mexe nas variações, nos dois caminhos", () => {
  const MODELO = "{Oi {{primeiro_nome}}|Olá}, tudo bem?";
  // Preparação (congela o corpo com os valores blindados) e envio (sorteia), como em `rodada.ts`.
  const envioReal = (nome: string, semente: string) => {
    const congelado = renderizar(MODELO, { nome }).texto;
    return renderizar(congelado, { nome }, QUANDO, semente).texto;
  };
  // O envio de teste (`acoes.ts`) usa `renderizarComoNoEnvio`, sem semente.
  const envioDeTeste = (nome: string) => renderizarComoNoEnvio(MODELO, { nome }, QUANDO).texto;

  const saidas = (f: (i: number) => string) => {
    const vistas = new Set<string>();
    for (let i = 0; i < 300; i += 1) vistas.add(f(i));
    return [...vistas].sort();
  };

  it("variável dentro da opção varia, no envio real e no de teste", () => {
    const esperado = ["Oi Ana, tudo bem?", "Olá, tudo bem?"].sort();
    expect(saidas((i) => envioReal("Ana", `d${i}`))).toEqual(esperado);
    expect(saidas(() => envioDeTeste("Ana"))).toEqual(esperado);
  });

  it.each([
    ["{{{saudacao}}|Olá}, {{primeiro_nome}}!", ["Boa tarde, Ana!", "Olá, Ana!"]],
    ["{Oi, {{saudacao}}|Olá}, tudo bem?", ["Oi, Boa tarde, tudo bem?", "Olá, tudo bem?"]],
  ])("a saudação dentro da opção varia, no envio real e no de teste: %s", (modelo, esperado) => {
    const congelado = renderizar(modelo, { nome: "Ana" }).texto;
    expect(saidas((i) => renderizar(congelado, { nome: "Ana" }, QUANDO, `d${i}`).texto)).toEqual(esperado);
    expect(saidas(() => renderizarComoNoEnvio(modelo, { nome: "Ana" }, QUANDO).texto)).toEqual(esperado);
  });

  it("'Ana|Bia' não vira uma terceira opção: a barra do nome sai literal", () => {
    const esperado = ["Oi Ana|Bia, tudo bem?", "Olá, tudo bem?"].sort();
    expect(saidas((i) => envioReal("Ana|Bia", `d${i}`))).toEqual(esperado);
    expect(saidas(() => envioDeTeste("Ana|Bia"))).toEqual(esperado);
  });

  it("chave no nome (aberta, fechada ou um grupo inteiro) fica literal e não quebra a variação", () => {
    for (const nome of ["A{na", "Ana}", "{João|Zé}", "}{|"]) {
      const esperado = [`Oi ${nome}, tudo bem?`, "Olá, tudo bem?"].sort();
      expect(saidas((i) => envioReal(nome, `d${i}`))).toEqual(esperado);
      expect(saidas(() => envioDeTeste(nome))).toEqual(esperado);
    }
  });

  it("o texto sem variável dentro continua variando como antes", () => {
    const congelado = renderizar("{olá|oi}, {{primeiro_nome}}!", { nome: "Ana|Bia" }).texto;
    const vistas = new Set<string>();
    for (let i = 0; i < 100; i += 1) vistas.add(renderizar(congelado, { nome: "Ana|Bia" }, QUANDO, `d${i}`).texto);
    expect([...vistas].sort()).toEqual(["oi, Ana|Bia!", "olá, Ana|Bia!"]);
  });
});
