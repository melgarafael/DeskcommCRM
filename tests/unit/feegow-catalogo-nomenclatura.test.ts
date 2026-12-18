import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const catalogo = readFileSync("app/app/integrations/feegow/_catalogos.tsx", "utf8");

describe("nomenclatura do catálogo Feegow", () => {
  it("explica que consultas particulares são procedimentos", () => {
    expect(catalogo).toContain(
      "[" + '"procedimentos", t("Procedimentos")' + "]",
    );
    expect(catalogo).not.toContain('t("Procedimentos (consultas particulares)")');
    expect(catalogo).not.toContain('t("Consultas particulares")');
  });
});
