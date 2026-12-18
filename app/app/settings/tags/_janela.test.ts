import { describe, expect, it } from "vitest";
import { janelaDeTags } from "./_janela";

describe("corte de etiquetas", () => {
  it("calcula a ordem inversa sobre o conjunto inteiro", () => {
    expect(janelaDeTags(47, 1, 20, "desc")).toEqual({ pagina: 1, quantidade: 20, offset: 27 });
    expect(janelaDeTags(47, 2, 20, "desc")).toEqual({ pagina: 2, quantidade: 20, offset: 7 });
    expect(janelaDeTags(47, 3, 20, "desc")).toEqual({ pagina: 3, quantidade: 7, offset: 0 });
    expect(janelaDeTags(47, 9, 20, "asc")).toEqual({ pagina: 3, quantidade: 7, offset: 40 });
  });
});
