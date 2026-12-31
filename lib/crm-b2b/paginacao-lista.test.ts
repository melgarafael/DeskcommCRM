import { describe, expect, it } from "vitest";
import { parametrosDaPagina } from "./paginacao-lista";

describe("parâmetros da lista de empresas", () => {
  it("preserva o contrato legado quando não há page", () => {
    expect(
      parametrosDaPagina(new URLSearchParams("limit=5"), ["updated_at", "legal_name"]),
    ).toBeUndefined();
  });
  it("valida página, tamanho e colunas de ordenação", () => {
    expect(
      parametrosDaPagina(
        new URLSearchParams("page=2&limit=20&order_by=legal_name&order_dir=desc"),
        ["updated_at", "legal_name"],
      ),
    ).toEqual({ page: 2, limit: 20, order_by: "legal_name", order_dir: "desc" });
    expect(() => parametrosDaPagina(new URLSearchParams("page=0"), ["updated_at"])).toThrow();
    expect(() =>
      parametrosDaPagina(new URLSearchParams("page=1&order_by=organization_id"), ["updated_at"]),
    ).toThrow();
  });

  it("sem order_dir, usa a direção com que a tela abre", () => {
    // Lista que abre em "mais recente primeiro": o default é desc, senão quem
    // integra mandando só page+order_by recebe a ordem invertida da tela.
    expect(
      parametrosDaPagina(new URLSearchParams("page=1"), ["updated_at"], "updated_at", "desc"),
    ).toMatchObject({ order_by: "updated_at", order_dir: "desc" });
    // Lista que abre em ordem crescente (linhas da importação) continua asc.
    expect(
      parametrosDaPagina(new URLSearchParams("page=1"), ["row_number"], "row_number"),
    ).toMatchObject({ order_by: "row_number", order_dir: "asc" });
    // Explícito sempre ganha do default.
    expect(
      parametrosDaPagina(
        new URLSearchParams("page=1&order_dir=asc"),
        ["updated_at"],
        "updated_at",
        "desc",
      ),
    ).toMatchObject({ order_dir: "asc" });
  });
});
