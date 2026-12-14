import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "@/components/ui/button";

/**
 * O BOTÃO LIGADO TEM DE SE VER — e a cor tem de ser a da marca, no texto normal.
 *
 * O jsdom não calcula CSS, então o que o teste mede é o contrato: o botão carrega as
 * classes que casam com `aria-pressed="true"` e com `data-ativo="true"`, e o atributo
 * `data-ativo` só existe quando o filtro tem valor escolhido.
 */
describe("Button: estado ligado", () => {
  it("o outline carrega o estilo do interruptor ligado (aria-pressed) e do filtro ativo (data-ativo)", () => {
    render(<Button variant="outline">Compacta</Button>);
    const cls = screen.getByRole("button", { name: "Compacta" }).className;
    expect(cls).toContain("aria-pressed:border-accent");
    expect(cls).toContain("aria-pressed:bg-accent/10");
    expect(cls).toContain("data-[ativo=true]:border-accent");
    expect(cls).toContain("data-[ativo=true]:bg-accent/10");
  });

  it("o texto do ligado fica na cor normal, nunca na da marca (sem teste de contraste do par)", () => {
    render(<Button variant="outline">Pessoais</Button>);
    const cls = screen.getByRole("button", { name: "Pessoais" }).className;
    expect(cls).toContain("aria-pressed:text-text");
    expect(cls).toContain("aria-pressed:hover:text-text");
    expect(cls).toContain("data-[ativo=true]:text-text");
    expect(cls).not.toContain("aria-pressed:text-accent");
    expect(cls).not.toContain("data-[ativo=true]:text-accent");
  });

  it("não engrossa a borda nem muda o peso: o ligado não pode empurrar o botão vizinho", () => {
    render(<Button variant="outline">Compacta</Button>);
    const cls = screen.getByRole("button", { name: "Compacta" }).className;
    expect(cls).not.toMatch(/aria-pressed:(border-2|font-|px-|w-)/);
    expect(cls).not.toMatch(/data-\[ativo=true\]:(border-2|font-|px-|w-)/);
  });

  it("`ativo` marca data-ativo; sem ele o atributo não existe", () => {
    const { rerender } = render(
      <Button variant="outline" ativo>
        Responsável: Eu
      </Button>,
    );
    expect(screen.getByRole("button").getAttribute("data-ativo")).toBe("true");
    rerender(
      <Button variant="outline" ativo={false}>
        Responsável: Todos
      </Button>,
    );
    expect(screen.getByRole("button").hasAttribute("data-ativo")).toBe(false);
    rerender(<Button variant="outline">Responsável: Todos</Button>);
    expect(screen.getByRole("button").hasAttribute("data-ativo")).toBe(false);
  });

  it("o aria-pressed continua sendo o do chamador: o botão não o inventa", () => {
    render(
      <Button variant="outline" aria-pressed={true}>
        Compacta
      </Button>,
    );
    expect(screen.getByRole("button").getAttribute("aria-pressed")).toBe("true");
    render(<Button variant="outline">Outro</Button>);
    expect(screen.getByRole("button", { name: "Outro" }).hasAttribute("aria-pressed")).toBe(false);
  });

  it("a variante cheia (default) não ganha o estilo suave: ela já é o ligado de quem a escolhe", () => {
    render(<Button variant="default">Salvar</Button>);
    expect(screen.getByRole("button").className).not.toContain("aria-pressed:bg-accent/10");
  });
});
