import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DialogFooter } from "./dialog";
import { SheetFooter } from "./sheet";

describe("rodapé de janela no celular", () => {
  it("DialogFooter separa os botões empilhados e mantém o espaço do computador", () => {
    render(<DialogFooter data-testid="rodape" />);
    expect(screen.getByTestId("rodape")).toHaveClass("max-sm:gap-2", "sm:space-x-2");
  });

  it("SheetFooter separa os botões empilhados e mantém o espaço do computador", () => {
    render(<SheetFooter data-testid="rodape" />);
    expect(screen.getByTestId("rodape")).toHaveClass("max-sm:gap-2", "sm:space-x-2");
  });
});
