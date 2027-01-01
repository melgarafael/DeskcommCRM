import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import uk from "@/lib/i18n/traducoes/uk.json";

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => (uk as Record<string, string>)[texto] ?? `SEM TRADUÇÃO: ${texto}`,
}));

import { PreviaDaReceita } from "./PreviaDaReceita";

const previa = (linha: Record<string, unknown>) => ({
  colunas: Object.keys(linha),
  linhas: [linha],
  linhas_devolvidas: 1,
  truncado: false,
});

describe("a pré-visualização dos produtos em ucraniano", () => {
  it("colunas, disponibilidade e variações saem traduzidas, sem os códigos da loja", () => {
    const { container } = render(
      <PreviaDaReceita
        previa={previa({
          id: 13,
          titulo: "Футболка",
          preco: "300",
          sku: "FUT",
          estoque: "instock",
          quantidade: 4,
          variacoes:
            "Розмір: M | preco=320 | estoque=outofstock | quantidade=0 | sku=FUT-M; Розмір: S | preco=sem preço | estoque=onbackorder",
          link: "https://loja.exemplo/futbolka",
          termo: "футболка",
        })}
      />,
    );
    for (const nome of ["Назва", "Ціна", "Наявність", "Кількість", "Варіації", "Посилання", "Пошук"]) {
      expect(screen.getByText(nome)).toBeTruthy();
    }
    expect(screen.getByText("Є в наявності")).toBeTruthy();
    expect(screen.getByText("Розмір: M, Ціна: 320, Наявність: Немає в наявності, Кількість: 0, SKU: FUT-M")).toBeTruthy();
    expect(screen.getByText("Розмір: S, Ціна: без ціни, Наявність: Під замовлення")).toBeTruthy();
    expect(container.textContent).not.toMatch(/SEM TRADUÇÃO|preco|estoque|instock|outofstock/);
  });

  it("coluna mapeada pelo administrador fica com o nome dela, e link que não é http não vira link", () => {
    const { container } = render(<PreviaDaReceita previa={previa({ bairro: "Centro", link: "javascript:alert(1)" })} />);
    expect(screen.getByText("bairro")).toBeTruthy();
    expect(container.querySelector("a")).toBeNull();
  });
});
