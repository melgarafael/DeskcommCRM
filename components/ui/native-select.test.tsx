import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Field } from "./field";
import { CLASSES_DO_SELECT_NATIVO, NativeSelect } from "./native-select";

describe("NativeSelect", () => {
  it("usa as mesmas medidas do Input (h-10, min-h-11 no celular, lg:min-h-0)", () => {
    render(
      <NativeSelect aria-label="Moeda">
        <option>BRL</option>
      </NativeSelect>,
    );
    const select = screen.getByRole("combobox", { name: "Moeda" });
    for (const classe of ["h-10", "min-h-11", "lg:min-h-0", "md:text-sm"]) {
      expect(select).toHaveClass(classe);
    }
    expect(CLASSES_DO_SELECT_NATIVO).toContain("h-10");
  });

  it("recebe id e aria-* do Field e aceita className", () => {
    render(
      <Field label="Moeda" error="Escolha uma moeda.">
        <NativeSelect className="w-auto">
          <option>BRL</option>
        </NativeSelect>
      </Field>,
    );
    const select = screen.getByLabelText("Moeda");
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select).toHaveClass("w-auto");
  });
});
