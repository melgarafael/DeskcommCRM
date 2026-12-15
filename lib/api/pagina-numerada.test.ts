import { describe, expect, it } from "vitest";
import { lerPaginaNumerada } from "./pagina-numerada";

describe("paginação numerada", () => {
  it("mantém o modo legado quando page não foi enviado", () => {
    expect(lerPaginaNumerada(new URLSearchParams())).toBeNull();
  });

  it("aceita uma página e define o tamanho padrão", () => {
    expect(lerPaginaNumerada(new URLSearchParams("page=2"))).toMatchObject({
      success: true,
      data: { page: 2, per_page: 20 },
    });
  });

  it.each(["page=0", "page=abc", "page=100001", "page=1&per_page=Infinity", "page=1&per_page=101", "page=1&per_page=1.5"])(
    "recusa parâmetros inválidos: %s",
    (query) => expect(lerPaginaNumerada(new URLSearchParams(query))?.success).toBe(false),
  );
});
