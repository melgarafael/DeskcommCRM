import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AssistenteMensagem } from "./AssistenteMensagem";

afterEach(cleanup);

describe("mensagem visual compartilhada", () => {
  it("mostra a fala do usuário apenas no balão à direita", () => {
    render(<AssistenteMensagem role="user" content="Explique o fluxo" />);
    expect(screen.getByLabelText("Sua mensagem").className).toContain("bg-surface-elevated");
    expect(screen.getByLabelText("Sua mensagem").className).toContain("rounded-tr-none");
    expect(screen.getByLabelText("Sua mensagem").className).not.toContain("after:");
    expect(screen.queryByText("Assistente")).toBeNull();
    expect(screen.queryByText("Você")).toBeNull();
  });

  it("usa a superfície branca na janela, sem ponta na bolha", () => {
    render(<AssistenteMensagem role="user" content="Explique o fluxo" emJanela />);
    const bolha = screen.getByLabelText("Sua mensagem");
    expect(bolha.className).toContain("bg-card");
    expect(bolha.className).toContain("rounded-tr-none");
    expect(bolha.className).not.toContain("after:");
  });

  it("mostra a fala da IA sem balão e limpa marcas simples de Markdown", () => {
    render(<AssistenteMensagem role="assistant" content="### Resposta\n**Pronto**" />);
    const texto = screen.getByText("Assistente").parentElement?.nextElementSibling?.textContent;
    expect(texto).toContain("Resposta");
    expect(texto).toContain("Pronto");
    expect(texto).not.toContain("###");
    expect(texto).not.toContain("**");
    expect(screen.queryByLabelText("Sua mensagem")).toBeNull();
  });
});
