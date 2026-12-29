import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CanalWhatsappQrClient } from "./CanalWhatsappQrClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const estadoBase = {
  label: "Servidor de WhatsApp",
  modes: { managed: false, manual: true },
  connections: [] as Array<Record<string, unknown>>,
};

const conexao = {
  id: "s1",
  display_name: "Atendimento",
  phone_number: "+5511999998888",
  status: "SCAN_QR_CODE",
  webhook_path_token: "tok-segredo-caminho",
  webhook_url: "https://crm/api/v1/webhooks/channel/tok",
  created_at: "2026-12-01T00:00:00Z",
};

const statusBase = {
  session_id: "s1",
  display_name: "Atendimento",
  phone_number: "+5511999998888",
  connected: true,
  logged_in: false,
  qr_code: "data:image/png;base64,AAA",
  jid: null,
  status: "SCAN_QR_CODE",
  reachable: true,
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CanalWhatsappQrClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("formulário manual envia URL e token, limpa o token e não exibe segredo na lista", async () => {
  h.get.mockResolvedValue({ data: estadoBase });
  h.post.mockResolvedValue({ data: { connected: true, channel_session_id: "s1" } });
  mount();
  await screen.findByText("Token da instância");
  fireEvent.change(screen.getByLabelText("URL do servidor"), {
    target: { value: "https://servidor.exemplo.com" },
  });
  const token = screen.getByLabelText("Token da instância") as HTMLInputElement;
  expect(token.type).toBe("password");
  fireEvent.change(token, { target: { value: "token-segredo-1234" } });
  fireEvent.click(screen.getByRole("button", { name: "Conectar" }));
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/whatsapp-qr", {
      acao: "conectar_manual",
      base_url: "https://servidor.exemplo.com",
      token: "token-segredo-1234",
    }),
  );
  await waitFor(() => expect(token.value).toBe(""));
  expect(screen.queryByText(/token-segredo-1234/)).toBeNull();
});

it("modo gerenciado só aparece quando o servidor informa que está disponível", async () => {
  h.get.mockResolvedValue({ data: { ...estadoBase, modes: { managed: false, manual: true } } });
  mount();
  await screen.findByText("Token da instância");
  expect(screen.queryByRole("button", { name: "Criar instância e conectar" })).toBeNull();
  cleanup();
  h.get.mockResolvedValue({ data: { ...estadoBase, modes: { managed: true, manual: true } } });
  mount();
  const botao = await screen.findByRole("button", { name: "Criar instância e conectar" });
  fireEvent.click(botao);
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/whatsapp-qr", {
      acao: "conectar_gerenciado",
    }),
  );
});

it("conexão em pareamento mostra o QR, e para de buscar e fecha o QR quando o status vira WORKING", async () => {
  let chamadasStatus = 0;
  h.get.mockImplementation(async (url: string) => {
    if (url === "/api/v1/channels/whatsapp-qr") {
      return { data: { ...estadoBase, connections: [conexao] } };
    }
    if (url.includes("/status")) {
      chamadasStatus += 1;
      const status = chamadasStatus === 1 ? "SCAN_QR_CODE" : "WORKING";
      return {
        data: {
          ...statusBase,
          status,
          logged_in: status === "WORKING",
          qr_code: status === "SCAN_QR_CODE" ? statusBase.qr_code : null,
        },
      };
    }
    throw new Error(`url inesperada: ${url}`);
  });
  mount();
  const img = await screen.findByRole("img", { name: "QR para conectar o WhatsApp" });
  expect(img.getAttribute("src")).toContain("data:image/png");
  expect(screen.getByText(/Escanear o QR/)).toBeTruthy();

  await waitFor(
    () => expect(screen.queryByRole("img", { name: "QR para conectar o WhatsApp" })).toBeNull(),
    { timeout: 6000 },
  );
  const depoisDeWorking = chamadasStatus;
  await new Promise((resolve) => setTimeout(resolve, 2300));
  expect(chamadasStatus).toBe(depoisDeWorking);
});

it("reconectar envia a ação e volta a mostrar o QR do pareamento", async () => {
  const conectada = { ...conexao, status: "WORKING" };
  h.get.mockImplementation(async (url: string) => {
    if (url === "/api/v1/channels/whatsapp-qr") {
      return { data: { ...estadoBase, connections: [conectada] } };
    }
    if (url.includes("/status")) return { data: statusBase };
    throw new Error(`url inesperada: ${url}`);
  });
  h.post.mockResolvedValue({ data: { reconnected: true, session_id: "s1", status: "STARTING" } });
  mount();
  await screen.findByText("Atendimento");
  fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/whatsapp-qr", {
      acao: "reconectar",
      session_id: "s1",
    }),
  );
  expect(await screen.findByRole("img", { name: "QR para conectar o WhatsApp" })).toBeTruthy();
});

it("desconectar pede confirmação nomeando o alvo e só então chama a rota", async () => {
  const conectada = { ...conexao, status: "WORKING" };
  h.get.mockResolvedValue({ data: { ...estadoBase, connections: [conectada] } });
  h.post.mockResolvedValue({ data: { disconnected: true, webhook: "removido" } });
  mount();
  await screen.findByText("Atendimento");
  fireEvent.click(screen.getByRole("button", { name: "Desconectar" }));
  expect(await screen.findByText("Desconectar Atendimento?")).toBeTruthy();
  expect(
    screen.getByText(
      "Desconectar remove só o recebimento deste número no CRM. A instância no servidor continua conectada — ela não é deslogada nem apagada.",
    ),
  ).toBeTruthy();
  expect(h.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sim, desconectar" }));
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/whatsapp-qr", {
      acao: "desconectar",
      session_id: "s1",
    }),
  );
});

it("não mostra URL de webhook nem token guardado na listagem", async () => {
  const conectada = { ...conexao, status: "WORKING", webhook_path_token: "segredo-do-caminho" };
  h.get.mockResolvedValue({ data: { ...estadoBase, connections: [conectada] } });
  mount();
  await screen.findByText("Atendimento");
  expect(screen.queryByText(/segredo-do-caminho/)).toBeNull();
  expect(screen.queryByText(/webhooks\/channel/)).toBeNull();
});
