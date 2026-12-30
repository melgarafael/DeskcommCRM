import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MudarStatus } from "./_status";

const mocks = vi.hoisted(() => ({ mudar: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/app/actions/ouvidoria/mudar-status-manifestacao", () => ({
  mudarStatusDaManifestacao: mocks.mudar,
}));

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  mocks.mudar.mockReset();
  mocks.refresh.mockReset();
});
afterEach(cleanup);

describe("manifestation status feedback", () => {
  it("allows a retry with the same reopening reason after the request rejects", async () => {
    mocks.mudar.mockRejectedValueOnce(new Error("network interrupted"));
    mocks.mudar.mockResolvedValueOnce({ ok: true, de: "concluida", para: "recebida" });
    const user = userEvent.setup();
    render(<MudarStatus id={ID} de="concluida" opcoes={[{ para: "recebida", reabertura: true }]} />);

    await user.click(screen.getByRole("button", { name: "Recebida" }));
    await user.type(screen.getByRole("textbox"), "O atendimento precisa ser revisto.");
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível salvar o status.");
    expect(screen.getByRole("textbox")).toHaveValue("O atendimento precisa ser revisto.");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled();
    expect(mocks.refresh).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
    expect(mocks.mudar.mock.calls).toEqual([
      [{ id: ID, status: "recebida", motivo: "O atendimento precisa ser revisto." }],
      [{ id: ID, status: "recebida", motivo: "O atendimento precisa ser revisto." }],
    ]);
  });

  it("keeps the successful status confirmation visible after clearing the selected action", async () => {
    mocks.mudar.mockResolvedValueOnce({ ok: true, de: "recebida", para: "em_analise" });
    const user = userEvent.setup();
    render(<MudarStatus id={ID} de="recebida" opcoes={[{ para: "em_analise", reabertura: false }]} />);

    await user.click(screen.getByRole("button", { name: "Em análise" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Status atualizado.");
    expect(screen.queryByRole("button", { name: "Salvar" })).not.toBeInTheDocument();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("still translates an explicit transition refusal and leaves the action enabled", async () => {
    mocks.mudar.mockResolvedValueOnce({ ok: false, error: "conflito" });
    const user = userEvent.setup();
    render(<MudarStatus id={ID} de="recebida" opcoes={[{ para: "em_analise", reabertura: false }]} />);
    await user.click(screen.getByRole("button", { name: "Em análise" }));
    await user.click(screen.getByRole("button", { name: "Salvar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("A manifestação mudou enquanto você decidia.");
    expect(screen.getByRole("button", { name: "Salvar" })).toBeEnabled();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
