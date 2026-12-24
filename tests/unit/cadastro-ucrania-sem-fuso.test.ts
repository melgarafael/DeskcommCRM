import { describe, expect, it } from "vitest";

import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";

describe("cadastro de empresa da Ucrânia sem fuso do navegador", () => {
  it("deduz o fuso de Kyiv pela região do Accept-Language", () => {
    expect(perfilDaEmpresaNova({ acceptLanguage: "en-UA,en;q=0.9" }).timezone).toBe("Europe/Kyiv");
  });
});
