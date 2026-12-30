/**
 * #7137 — os botões de zoom do fluxo da cadência são só ícones. O leitor de
 * tela já ouve o nome deles pelo aria-label; quem usa o mouse precisa ver o
 * mesmo nome ao passar o mouse, pelo title.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { CanvasDoFluxo } from "@/app/app/cadencias/[id]/_components/CanvasDoFluxo";
import { configuracaoPadrao } from "@/lib/cadencias/exemplos";

describe("#7137 — dica ao passar o mouse nos botões de zoom da cadência", () => {
  it("aproximar, afastar e tamanho original mostram title igual ao aria-label", () => {
    render(
      <CanvasDoFluxo
        passos={[]}
        configuracao={configuracaoPadrao()}
        numeros={new Map()}
        erros={new Map()}
        selecionado={null}
        somenteLeitura={false}
        onSelecionar={vi.fn()}
        onInserir={vi.fn()}
        onDuplicar={vi.fn()}
        onExcluir={vi.fn()}
        onAbrirConfiguracoes={vi.fn()}
      />,
    );

    for (const nome of ["Aproximar", "Afastar", "Tamanho original"]) {
      const botao = screen.getByRole("button", { name: nome });
      expect(botao.getAttribute("aria-label")).toBe(nome);
      expect(botao.getAttribute("title")).toBe(botao.getAttribute("aria-label"));
    }
  });
});
