import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), showError: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: api.get, post: api.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: api.showError }));

import { DiasBloqueados } from "./DiasBloqueados";

type Exception = {
  id: string;
  user_id: string;
  exception_date: string;
  is_unavailable: boolean;
  start_minute: number;
  end_minute: number;
  reason: string | null;
};

let saved: Exception[];
let failSecond: boolean;
const transientError = new Error("Temporary service failure");

beforeEach(() => {
  saved = [];
  failSecond = true;
  vi.resetAllMocks();
  api.get.mockImplementation(async () => ({ data: saved.map((row) => ({ ...row })) }));
  api.post.mockImplementation(async (_url: string, body: Omit<Exception, "id" | "user_id" | "reason">) => {
    if (body.exception_date === "2027-01-08" && failSecond) {
      failSecond = false;
      throw transientError;
    }
    // The route returns 409 for the database's person/date/start-minute key.
    if (saved.some((row) => row.exception_date === body.exception_date && row.start_minute === body.start_minute)) {
      throw new Error("An exception already exists for this date and start time");
    }
    const row = { ...body, id: String(saved.length + 1), user_id: "me", reason: null };
    saved = [...saved, row];
    return { data: row };
  });
});

async function submitBatch() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><DiasBloqueados podeEditar usuarioAtualId="me" pessoas={[]} /></QueryClientProvider>);
  const user = userEvent.setup();
  await screen.findByText("Nenhum dia fora da rotina daqui para a frente.");
  await user.type(screen.getByLabelText("Dia"), "2027-01-01");
  await user.type(screen.getByLabelText("Repetir toda semana até (opcional)"), "2027-01-15");
  await user.click(screen.getByRole("button", { name: "Fechar este dia" }));
  await waitFor(() => expect(api.showError).toHaveBeenCalled());
  expect(api.showError.mock.calls[0]?.[0]).toBe(transientError);
  return user;
}

describe("weekly exception batch recovery", () => {
  it("shows the saved prefix after a later request fails, preserving the form and error", async () => {
    await submitBatch();

    expect(saved.map((row) => row.exception_date)).toEqual(["2027-01-01"]);
    expect(await screen.findAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByLabelText("Dia")).toHaveValue("2027-01-01");
    expect(screen.getByLabelText("Repetir toda semana até (opcional)")).toHaveValue("2027-01-15");
    expect(screen.queryByTestId("resultado-do-lote")).not.toBeInTheDocument();
  });

  it("retries only the unsaved dates instead of stopping at a conflict on the first date", async () => {
    const user = await submitBatch();
    const button = screen.getByRole("button", { name: "Fechar este dia" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);

    await waitFor(() => expect(saved.map((row) => row.exception_date)).toEqual([
      "2027-01-01", "2027-01-08", "2027-01-15",
    ]));
    expect(api.post.mock.calls.map((call) => call[1].exception_date)).toEqual([
      "2027-01-01", "2027-01-08", "2027-01-08", "2027-01-15",
    ]);
    expect(api.showError).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("resultado-do-lote")).toHaveTextContent("2 dia(s) gravado(s) · 1 já existia(m)");
  });

  it("keeps retry disabled until the refreshed list arrives", async () => {
    let releaseRefresh = () => {};
    api.get.mockImplementationOnce(async () => ({ data: [] })).mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseRefresh = () => resolve({ data: saved.map((row) => ({ ...row })) });
      }),
    );

    await submitBatch();
    try {
      await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("button", { name: "Fechar este dia" })).toBeDisabled();
    } finally {
      releaseRefresh();
    }
    await waitFor(() => expect(screen.getByRole("button", { name: "Fechar este dia" })).toBeEnabled());
  });

  it("does not report success or clear the form when the first request fails", async () => {
    api.post.mockRejectedValueOnce(transientError);
    await submitBatch();

    expect(saved).toEqual([]);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Dia")).toHaveValue("2027-01-01");
    expect(screen.queryByTestId("resultado-do-lote")).not.toBeInTheDocument();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });
});
