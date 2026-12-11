import { describe, expect, it } from "vitest";
import { chaveDosLeadsPaginados } from "./useLeadsPaginados";

describe("cache das páginas de negócios", () => {
  it("distingue tamanhos de página para não mostrar dados da consulta anterior", () => {
    expect(chaveDosLeadsPaginados("funil", 1, {}, 20)).not.toEqual(chaveDosLeadsPaginados("funil", 1, {}, 50));
  });
});
