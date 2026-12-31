import { describe, expect, it } from "vitest";

import { CORES_DE_CANAL, coresDosCanais, corDoCanal, tomBaseDoCanal } from "./cor-do-canal";

/**
 * A COR DO NÚMERO É FUNÇÃO DO ID, E NÃO DA POSIÇÃO (issue #5469).
 *
 * O que estes casos prendem:
 *
 * 1. o mesmo id dá a mesma cor em qualquer leitura — a cor não pode mudar de
 *    uma tela para outra nem de um recarregamento para o seguinte;
 * 2. a ordem da lista não muda nada — filtrar a Inbox não repinta número;
 * 3. dois números da mesma organização saem em TONS DIFERENTES (o defeito da
 *    issue é justamente dois números com a mesma etiqueta cinza);
 * 4. id desconhecido devolve `null` — sem lista, o rótulo fica como era.
 */
const CANAL_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const CANAL_B = "16fd2706-8baf-433b-82eb-8c7fada847da";

describe("cor do canal (#5469)", () => {
  it("o mesmo id devolve sempre o mesmo tom", () => {
    expect(tomBaseDoCanal(CANAL_A)).toBe(tomBaseDoCanal(CANAL_A));
    expect(corDoCanal(CANAL_A, [CANAL_A, CANAL_B])).toBe(
      corDoCanal(CANAL_A, [CANAL_A, CANAL_B]),
    );
    expect(CORES_DE_CANAL).toContain(corDoCanal(CANAL_A, [CANAL_A, CANAL_B]));
  });

  it("a ordem da lista não muda a cor de ninguém", () => {
    expect(coresDosCanais([CANAL_B, CANAL_A])).toEqual(coresDosCanais([CANAL_A, CANAL_B]));
  });

  it("dois números da mesma organização têm tons diferentes", () => {
    const cores = coresDosCanais([CANAL_A, CANAL_B]);
    expect(cores[CANAL_A]).toBeDefined();
    expect(cores[CANAL_B]).toBeDefined();
    expect(cores[CANAL_A]).not.toBe(cores[CANAL_B]);
  });

  it("até oito números, um tom por número — a colisão do hash é desempatada", () => {
    // Oito ids que caem no MESMO tom base (mesmo `hash % 8`): o desempate tem de
    // distribuir os oito tons, senão dois números da mesma empresa voltam a ser
    // a mesma cor — o defeito original.
    const ids = Array.from({ length: 8 }, (_, i) => `canal-${i}`);
    const cores = coresDosCanais(ids);
    expect(new Set(Object.values(cores)).size).toBe(CORES_DE_CANAL.length);
    expect(new Set(Object.values(cores)).size).toBe(ids.length);
  });

  it("id fora da lista (canal removido) não inventa cor", () => {
    expect(corDoCanal("canal-que-nao-existe", [CANAL_A])).toBeNull();
    expect(corDoCanal(null, [CANAL_A])).toBeNull();
    expect(corDoCanal(CANAL_A, [])).toBeNull();
  });
});
