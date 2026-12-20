import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useApproveLgpdRequest", () => ({
  useApproveLgpdRequest: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { ApproveButton } from "./ApproveButton";

describe("ApproveButton: onde o operador aprova ou reprocessa", () => {
  it.each([
    ["received", "data_request", "Aprovar export"],
    ["received", "redact", "Aprovar anonimização"],
    ["pending_review", "redact", "Aprovar anonimização"],
    ["pending_review", "store_redact", "Aprovar exclusão (loja)"],
  ] as const)("%s / %s: mostra o botão", (status, tipo, rotulo) => {
    render(<ApproveButton requestId="p1" requestType={tipo} status={status} />);
    expect(screen.getByRole("button", { name: rotulo })).toBeTruthy();
  });

  it.each([
    ["pending_review", "data_request"],
    ["completed", "redact"],
    ["failed", "store_redact"],
    ["processing", "redact"],
  ] as const)("%s / %s: sem botão", (status, tipo) => {
    const { container } = render(<ApproveButton requestId="p1" requestType={tipo} status={status} />);
    expect(container.querySelector("button")).toBeNull();
  });

  it("store_redact: o diálogo diz o que sai (pedidos da Nuvemshop e o token) e o que fica", async () => {
    render(<ApproveButton requestId="p1" requestType="store_redact" status="pending_review" />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar exclusão (loja)" }));
    const texto = (await screen.findByRole("alertdialog")).textContent ?? "";
    expect(texto).toContain("os pedidos que vieram da Nuvemshop são anonimizados");
    expect(texto).toContain("Os contatos, os pedidos de outras lojas e a organização continuam como estão");
    expect(texto).not.toContain("deixa de operar");
  });

  it("store_redact segurado pela trava de reinstalação: o diálogo alerta para não aprovar", async () => {
    render(
      <ApproveButton
        requestId="p1"
        requestType="store_redact"
        status="pending_review"
        motivo="store_redact_reinstalacao_recente"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Aprovar exclusão (loja)" }));
    const alerta = within(await screen.findByRole("alertdialog")).getByRole("alert");
    expect(alerta.textContent).toContain("anonimiza os pedidos da Nuvemshop e desconecta a loja NESTA empresa");
    expect(alerta.textContent).toContain("provavelmente é da instalação anterior");
  });

  it.each([null, "partial_failure"])("store_redact com motivo %s: sem o alerta", async (motivo) => {
    render(<ApproveButton requestId="p1" requestType="store_redact" status="pending_review" motivo={motivo} />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar exclusão (loja)" }));
    expect(within(await screen.findByRole("alertdialog")).queryByRole("alert")).toBeNull();
  });
});
