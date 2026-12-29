import { describe, expect, it } from "vitest";

import { MINIMOS_DA_NOTA, rotuloDoPlaceholder } from "./rotulo-do-placeholder";

const COMPLETO = "Nota interna · só o time vê";
const CURTO = "Só o time vê…";
const naNota = (largura: number | null) =>
  rotuloDoPlaceholder(COMPLETO, CURTO, largura, MINIMOS_DA_NOTA);

describe("o rótulo do campo no modo Nota interna", () => {
  it("mostra a frase completa quando ela cabe numa linha", () => {
    expect(naNota(null)).toBe(COMPLETO);
    expect(naNota(320)).toBe(COMPLETO);
  });

  it("no campo do celular fica a versão curta, que ainda diz quem vê a nota", () => {
    // 125px é a área útil do campo numa tela de 375px (medida da #6181).
    expect(naNota(125)).toBe(CURTO);
  });

  it("abaixo da versão curta, corta com reticências em vez de quebrar a linha", () => {
    expect(naNota(70)).toMatch(/^Só.*…$/);
    expect(naNota(70).length).toBeLessThan(CURTO.length);
  });
});
