import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Paginacao, paginasVisiveis } from "./paginacao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

describe("paginasVisiveis", () => {
  it("até 7 páginas mostra todas", () => {
    expect(paginasVisiveis(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("no meio: primeira, vizinhas, última e reticências dos dois lados", () => {
    expect(paginasVisiveis(10, 18)).toEqual([1, "…", 9, 10, 11, "…", 18]);
  });

  it("nas pontas não inventa reticência onde não há buraco", () => {
    expect(paginasVisiveis(1, 18)).toEqual([1, 2, "…", 18]);
    expect(paginasVisiveis(2, 18)).toEqual([1, 2, 3, "…", 18]);
    expect(paginasVisiveis(18, 18)).toEqual([1, "…", 17, 18]);
  });
});

describe("<Paginacao>", () => {
  it("resume o intervalo e navega pelos botões", () => {
    const onPagina = vi.fn();
    render(<Paginacao pagina={2} totalDePaginas={18} total={347} tamanho={20} onPagina={onPagina} />);

    expect(screen.getByTestId("paginacao-resumo").textContent).toBe("Mostrando 21–40 de 347");
    fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
    fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
    fireEvent.click(screen.getByRole("button", { name: "Página 18" }));
    expect(onPagina.mock.calls).toEqual([[3], [1], [18]]);
    expect(screen.getByRole("button", { name: "Página 2" }).getAttribute("aria-current")).toBe("page");
  });

  it("na primeira página não volta; na última não avança", () => {
    const { rerender } = render(
      <Paginacao pagina={1} totalDePaginas={2} total={35} tamanho={20} onPagina={() => {}} />,
    );
    expect(screen.getByRole("button", { name: "Página anterior" })).toHaveProperty("disabled", true);
    rerender(<Paginacao pagina={2} totalDePaginas={2} total={35} tamanho={20} onPagina={() => {}} />);
    expect(screen.getByRole("button", { name: "Próxima página" })).toHaveProperty("disabled", true);
    expect(screen.getByTestId("paginacao-resumo").textContent).toBe("Mostrando 21–35 de 35");
  });
});

describe("<Paginacao compacto>", () => {
  it("numa coluna estreita esconde os números em qualquer largura e mostra 'página / total'", () => {
    render(
      <Paginacao pagina={2} totalDePaginas={18} total={347} tamanho={20} onPagina={vi.fn()} compacto />,
    );
    expect(screen.getByRole("button", { name: "Página 3" })).toHaveClass("hidden");
    expect(screen.getByRole("button", { name: "Primeira página" })).toHaveClass("hidden");
    expect(screen.getByText("2 / 18")).not.toHaveClass("sm:hidden");
  });
});
