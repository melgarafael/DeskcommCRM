import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { EntradaDaOuvidoria } from "./_entrada";

const mocks = vi.hoisted(() => ({ definir: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (text: string) => text }));
vi.mock("@/app/actions/settings/definir-ouvidoria", () => ({
  definirOuvidoriaDaEmpresa: mocks.definir,
}));

beforeEach(() => {
  mocks.definir.mockReset();
  mocks.refresh.mockReset();
});
afterEach(cleanup);

it("keeps the confirmed setting after a rejected request and lets the operator retry", async () => {
  const pending = Promise.withResolvers<{ ok: true }>();
  mocks.definir.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ ok: true });
  const user = userEvent.setup();
  render(<EntradaDaOuvidoria ligada={false} emailDoAviso={null} />);
  const intake = screen.getByRole("switch", { name: "Receber manifestações nesta empresa" });

  await user.click(intake);
  expect(intake).toBeDisabled();
  expect(intake).not.toBeChecked();
  pending.reject(new Error("Connection interrupted"));

  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível salvar. Tente de novo.");
  expect(intake).toBeEnabled();
  expect(intake).not.toBeChecked();
  expect(mocks.refresh).not.toHaveBeenCalled();

  await user.click(intake);
  await waitFor(() => expect(intake).toBeChecked());
  expect(intake).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(mocks.definir.mock.calls).toEqual([[{ ativa: true }], [{ ativa: true }]]);
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("keeps intake enabled when the server refuses to disable it", async () => {
  mocks.definir.mockResolvedValueOnce({ ok: false, error: "erro_ao_gravar" });
  const user = userEvent.setup();
  render(<EntradaDaOuvidoria ligada emailDoAviso={null} />);
  const intake = screen.getByRole("switch", { name: "Receber manifestações nesta empresa" });

  await user.click(intake);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(intake).toBeChecked();
  expect(intake).toBeEnabled();
  expect(mocks.definir).toHaveBeenCalledWith({ ativa: false });
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("saves the notification e-mail and tells the operator it was saved", async () => {
  mocks.definir.mockResolvedValueOnce({ ok: true });
  const user = userEvent.setup();
  render(<EntradaDaOuvidoria ligada emailDoAviso="antigo@empresa.test" />);
  const campo = screen.getByLabelText("E-mail que recebe o aviso de manifestação nova");
  expect(campo).toHaveValue("antigo@empresa.test");

  await user.clear(campo);
  await user.type(campo, "nova@empresa.test");
  await user.click(screen.getByRole("button", { name: "Salvar" }));

  expect(await screen.findByRole("status")).toHaveTextContent("E-mail do aviso salvo.");
  expect(mocks.definir).toHaveBeenCalledWith({ email_do_aviso: "nova@empresa.test" });
});

it("explains an invalid notification e-mail and keeps what was typed", async () => {
  mocks.definir.mockResolvedValueOnce({ ok: false, error: "validation_failed" });
  const user = userEvent.setup();
  render(<EntradaDaOuvidoria ligada emailDoAviso={null} />);
  const campo = screen.getByLabelText("E-mail que recebe o aviso de manifestação nova");

  await user.type(campo, "sem-arroba");
  await user.click(screen.getByRole("button", { name: "Salvar" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Informe um e-mail válido ou deixe em branco.");
  expect(campo).toHaveValue("sem-arroba");
});
