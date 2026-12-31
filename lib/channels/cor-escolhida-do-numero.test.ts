/**
 * A COR ESCOLHIDA PARA O NÚMERO — item 1 da issue #5469.
 *
 * ─── O que faltava depois da #5500 ─────────────────────────────────────────
 *
 * A #5500 pintou o rótulo com uma cor DERIVADA do id do canal: estável, mas não
 * escolhida por ninguém. A issue pede uma cor POR NÚMERO, escolhida na tela de
 * Conexões — "o rótulo usa a cor escolhida para aquele número".
 *
 * ─── As três regras que este arquivo mede ──────────────────────────────────
 *
 *  1. **A escolha vence a derivação.** Quem escolheu vermelho vê vermelho na
 *     Inbox, no cabeçalho, no filtro e no card — em toda tela, todo dia.
 *  2. **Quem não escolheu continua como hoje.** O mapa sem escolha tem de ser
 *     byte a byte o mesmo de antes; é o que garante "sem cor escolhida, tudo
 *     continua como hoje" sem precisar de sinalizador.
 *  3. **Dois números nunca saem no mesmo tom por acidente.** Se a escolha de um
 *     cai no tom que o outro derivava, o outro é empurrado para o próximo tom
 *     livre — senão "cor por número" volta a ser "dois verdes vizinhos", que é
 *     o defeito que a paleta mediu para não repetir.
 *
 * ─── Por que o contraste também mora aqui ──────────────────────────────────
 *
 * A regra do produto é fundo suave com texto escuro legível. A escolha passa
 * pelo MESMO caminho de render do chip (`estiloDoChip`), então o piso de 4,5 é
 * medido tom a tom — não a olho. Um tom novo na paleta que quebre o piso reprova
 * aqui ANTES de virar cor de número na tela.
 */
import { describe, expect, it } from "vitest";

import { PISOS, razaoDeContraste } from "@/lib/branding/contraste";
import { NOME_DO_TOM, PALETA_DE_ETIQUETAS, estiloDoChip } from "@/lib/tags/cor-da-etiqueta";

import { coresDosCanais } from "./cor-do-canal";

const A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const B = "16fd2706-8baf-433b-82eb-8c7fada847da";
const C = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("cor escolhida por número (#5469)", () => {
  it("a cor escolhida para o número vence a cor derivada do id", () => {
    const derivada = coresDosCanais([A, B])[A];
    expect(derivada, "o id deveria ter uma cor derivada antes da escolha").toBeTruthy();

    const mapa = coresDosCanais([A, B], { [A]: "#cf3716" });

    expect(mapa[A], "esperava a cor ESCOLHIDA no lugar da derivada").toBe("#cf3716");
  });

  it("o número sem escolha mantém exatamente a cor derivada de hoje", () => {
    const hoje = coresDosCanais([A, B]);
    // Um tom que ninguém está usando, para isolar a regra: a escolha de A não
    // pode mexer na cor de B.
    const livre = PALETA_DE_ETIQUETAS.find(
      (tom) => tom !== hoje[A] && tom !== hoje[B],
    );
    expect(livre, "a paleta precisa de um tom livre para este caso").toBeTruthy();

    const mapa = coresDosCanais([A, B], { [A]: livre! });

    expect(mapa[B], "sem escolha, B tem de continuar com a cor de hoje").toBe(hoje[B]);
    expect(mapa[A]).toBe(livre);
  });

  it("escolher o tom que outro número derivava empurra o outro — dois números nunca no mesmo tom", () => {
    const hoje = coresDosCanais([A, B]);
    const tomDeB = hoje[B]!;
    expect(tomDeB).toBeTruthy();

    const mapa = coresDosCanais([A, B], { [A]: tomDeB });

    expect(mapa[A], "a escolha de A tem de ser respeitada").toBe(tomDeB);
    expect(
      mapa[B],
      `B e A saíram no mesmo tom (${tomDeB}) — a cor deixaria de distinguir os números`,
    ).not.toBe(tomDeB);
    expect(mapa[B]).toBeTruthy();
  });

  it("tom antigo gravado no banco (#12a594) é lido como o tom novo da paleta", () => {
    // A #2373 escureceu verde-água e vermelho; quem escolheu antes tem o hex
    // velho na coluna. O rótulo tem de sair com o tom NOVO — é o que mantém o
    // texto branco legível sem migration de dados.
    const mapa = coresDosCanais([A], { [A]: "#12a594" });

    expect(mapa[A]).toBe("#00655a");
  });

  it("id sem escolha e sem lista não inventa cor", () => {
    expect(coresDosCanais([], { [A]: "#cf3716" })).toEqual({});
    expect(coresDosCanais([A, B], {})).toEqual(coresDosCanais([A, B]));
  });

  it("todo tom escolhido mantém o texto do rótulo em contraste de pelo menos 4,5", () => {
    for (const tom of PALETA_DE_ETIQUETAS) {
      const estilo = estiloDoChip(tom);
      expect(estilo, `${NOME_DO_TOM[tom]} (${tom}) deveria pintar pelo estiloDoChip`).toBeTruthy();
      const razao = razaoDeContraste(String(estilo!.color), tom);
      expect(
        razao,
        `${NOME_DO_TOM[tom]} (${tom}): texto ${String(estilo!.color)} sobre o fundo do tom deu ${razao.toFixed(3)}, abaixo do piso ${PISOS.texto}`,
      ).toBeGreaterThanOrEqual(PISOS.texto);
    }
  });

  it("a cor que chega ao rótulo é a mesma que o chip usaria para aquele tom", () => {
    const mapa = coresDosCanais([A, B, C], { [B]: "#0091ff" });

    expect(mapa[B]).toBe("#0091ff");
    const estilo = estiloDoChip(mapa[B]);
    expect(estilo).toEqual(estiloDoChip("#0091ff"));
    expect(
      razaoDeContraste(String(estilo!.color), "#0091ff"),
      "o texto do rótulo do número não pode cair abaixo do piso de leitura",
    ).toBeGreaterThanOrEqual(PISOS.texto);
  });
});
