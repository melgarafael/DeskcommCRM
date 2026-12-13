/**
 * O DIÁLOGO QUE PAUSA A RECONEXÃO DE UM NÚMERO RESTRITO (#5892).
 *
 * Prova o que a issue pede, um item por caso: explica que reconectar NÃO tira a
 * restrição, avisa que pode desconectar de novo, mostra o prazo quando existe,
 * e o botão padrão é «Esperar» — «Reconectar mesmo assim» é o secundário. Em
 * espanhol também, porque o diálogo é tela.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { DialogoDeNumeroRestrito } from "./DialogoDeNumeroRestrito";

function abrir(props: Partial<Parameters<typeof DialogoDeNumeroRestrito>[0]> = {}, locale = "pt-BR") {
  const onEsperar = vi.fn();
  const onConfirmar = vi.fn();
  render(
    <IdiomaProvider locale={locale}>
      <DialogoDeNumeroRestrito
        aberto
        ate={null}
        onEsperar={onEsperar}
        onConfirmar={onConfirmar}
        {...props}
      />
    </IdiomaProvider>,
  );
  return { onEsperar, onConfirmar };
}

describe("o diálogo de número restrito", () => {
  it("⭐ explica que reconectar não desfaz a restrição e que pode desconectar de novo", () => {
    abrir();
    const dialogo = screen.getByTestId("dialogo-numero-restrito");
    expect(dialogo).toHaveTextContent("Reconectar não desfaz a restrição");
    expect(dialogo).toHaveTextContent("Reconectar não tira a restrição");
    expect(dialogo).toHaveTextContent("o aparelho pode ser desvinculado");
    expect(dialogo).toHaveTextContent("esperar");
  });

  it("⭐ o botão padrão é «Esperar»; «Reconectar mesmo assim» é o secundário", () => {
    abrir();
    const esperar = screen.getByRole("button", { name: "Esperar" });
    const confirmar = screen.getByRole("button", { name: "Reconectar mesmo assim" });
    expect(esperar).toHaveFocus();
    // O primário é o que o produto recomenda; o secundário é o de contorno.
    expect(esperar.className).toContain("bg-accent");
    expect(confirmar.className).toContain("border-border");
  });

  it("«Esperar» fecha sem chamar a rota; «Reconectar mesmo assim» confirma", async () => {
    const { onEsperar, onConfirmar } = abrir();
    await userEvent.click(screen.getByRole("button", { name: "Esperar" }));
    expect(onEsperar).toHaveBeenCalledTimes(1);
    expect(onConfirmar).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Reconectar mesmo assim" }));
    expect(onConfirmar).toHaveBeenCalledTimes(1);
  });

  it("sem prazo medido, nenhuma data é inventada", () => {
    abrir({ ate: null });
    expect(screen.getByTestId("dialogo-numero-restrito")).not.toHaveTextContent("prazo informado");
  });

  it("com prazo, a data aparece em pt-BR", () => {
    abrir({ ate: "2026-12-20T18:00:00.000Z" });
    expect(screen.getByTestId("dialogo-numero-restrito")).toHaveTextContent(/prazo informado termina em .*2026/);
  });

  it("em espanhol, o diálogo inteiro", () => {
    abrir({ ate: "2026-12-20T18:00:00.000Z" }, "es");
    const dialogo = screen.getByTestId("dialogo-numero-restrito");
    expect(dialogo).toHaveTextContent("Reconectar no elimina la restricción");
    expect(screen.getByRole("button", { name: "Esperar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconectar de todos modos" })).toBeInTheDocument();
  });

  it("fechado, não desenha nada", () => {
    abrir({ aberto: false });
    expect(screen.queryByTestId("dialogo-numero-restrito")).toBeNull();
  });
});
