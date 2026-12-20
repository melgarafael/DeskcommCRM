import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CanalEmailClient } from "./CanalEmailClient";

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  remove: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: h.get, post: h.post, delete: h.remove },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: h.toastSuccess, error: h.toastError } }));

const SEGREDO = "whsec_" + "c".repeat(24);

const desconectado = {
  label: "E-mail",
  connected: false,
  channel_session_id: null,
  email_address: null,
  status: null,
  webhook_url: null,
  account_ready: true,
  has_webhook_secret: false,
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CanalEmailClient />
    </QueryClientProvider>,
  );
}

it("estado vazio: mostra os campos e o botão desabilitado até preencher", async () => {
  h.get.mockResolvedValue({ data: desconectado });
  mount();
  expect(await screen.findByText("Não conectado")).toBeTruthy();

  const endereco = screen.getByLabelText("Endereço da caixa") as HTMLInputElement;
  const segredo = screen.getByLabelText("Segredo do webhook") as HTMLInputElement;
  const botao = screen.getByRole("button", { name: "Conectar" });
  expect(endereco.value).toBe("");
  expect(segredo.value).toBe("");
  expect(botao).toHaveProperty("disabled", true);
  expect(screen.queryByText("URL do webhook")).toBeNull();
});

it("conectar faz POST com endereço e segredo e limpa o segredo da tela", async () => {
  h.get.mockResolvedValue({ data: desconectado });
  h.post.mockResolvedValue({ data: { ...desconectado, connected: true } });
  mount();
  await screen.findByText("Não conectado");

  const endereco = screen.getByLabelText("Endereço da caixa") as HTMLInputElement;
  const segredo = screen.getByLabelText("Segredo do webhook") as HTMLInputElement;
  fireEvent.change(endereco, { target: { value: " Caixa@Empresa.com " } });
  fireEvent.change(segredo, { target: { value: SEGREDO } });
  const botao = screen.getByRole("button", { name: "Conectar" });
  expect(botao).toHaveProperty("disabled", false);

  fireEvent.click(botao);
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/email", {
      email_address: "Caixa@Empresa.com",
      webhook_secret: SEGREDO,
    }),
  );
  await waitFor(() => expect(segredo.value).toBe(""));
  expect(h.toastSuccess).toHaveBeenCalledWith("A caixa de e-mail foi conectada.");
});

it("conectado: mostra o endereço e a URL do webhook para copiar, nunca o segredo", async () => {
  h.get.mockResolvedValue({
    data: {
      ...desconectado,
      connected: true,
      channel_session_id: "sess-1",
      email_address: "caixa@empresa.com",
      status: "WORKING",
      webhook_url: "https://crm.exemplo.com.br/api/v1/webhooks/channel/tok123",
      has_webhook_secret: true,
    },
  });
  h.remove.mockResolvedValue({ data: { connected: false } });
  mount();

  expect((await screen.findByTestId("canal-email-endereco")).textContent).toBe("caixa@empresa.com");
  expect(screen.getByText("URL do webhook")).toBeTruthy();
  expect(screen.getByText("https://crm.exemplo.com.br/api/v1/webhooks/channel/tok123")).toBeTruthy();
  expect(screen.queryByText(SEGREDO)).toBeNull();
  expect(screen.queryByText(/webhook_secret/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Desconectar" }));
  await waitFor(() => expect(h.remove).toHaveBeenCalledWith("/api/v1/channels/email"));
  expect(h.toastSuccess).toHaveBeenCalledWith("Caixa de e-mail desconectada.");
});

it("conta ausente: avisa que a conta Resend não está configurada e desabilita o conectar", async () => {
  h.get.mockResolvedValue({ data: { ...desconectado, account_ready: false } });
  mount();
  const aviso = await screen.findByTestId("canal-email-sem-conta");
  expect(aviso.textContent).toContain("A conta Resend da organização não está configurada");

  const endereco = screen.getByLabelText("Endereço da caixa") as HTMLInputElement;
  const segredo = screen.getByLabelText("Segredo do webhook") as HTMLInputElement;
  fireEvent.change(endereco, { target: { value: "caixa@empresa.com" } });
  fireEvent.change(segredo, { target: { value: SEGREDO } });
  expect(screen.getByRole("button", { name: "Conectar" })).toHaveProperty("disabled", true);
});
