import { expect, it } from "vitest";

import { missaoDaOrigem, origemDaMissao } from "./vocabulario-de-origem";

it("a origem devolve a missão só quando guarda um id de verdade", () => {
  const id = "3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b";
  expect(missaoDaOrigem(origemDaMissao(id))).toBe(id);
  for (const outra of [null, "", "followup", id, "trabalhador:", "trabalhador:missao", `trabalhador:${id}x`, `trabalhador: ${id}`]) {
    expect(missaoDaOrigem(outra), String(outra)).toBeNull();
  }
});
