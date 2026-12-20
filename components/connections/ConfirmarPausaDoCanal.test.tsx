/**
 * Confirmação antes de pausar um canal (#6217).
 *
 * Pausar age no canal inteiro: as conversas somem da caixa de entrada, o
 * envio para (o que chega segue gravado, fora da tela) e IA, follow-ups e
 * automações ficam desligados.
 * O teste prova que o clique em «Pausar» só abre o diálogo, que «Cancelar» não
 * manda nenhum PATCH e que «Sim, pausar» chama a mesma rota de antes — nas
 * duas telas que pausam canal: Conexões e Redes sociais.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type * as CanaisModule from "@/hooks/channels/useChannelSessions";
import type { ChannelSession } from "@/hooks/channels/useChannelSessions";

const getMock = vi.fn();
const postMock = vi.fn();
const patchMock = vi.fn();
const deleteMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...a: unknown[]) => getMock(...a),
    post: (...a: unknown[]) => postMock(...a),
    patch: (...a: unknown[]) => patchMock(...a),
    delete: (...a: unknown[]) => deleteMock(...a),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/channels/usePacingKnobs", () => ({
  usePacingKnobs: () => ({ data: { items: [] } }),
}));
vi.mock("@/components/connections/AntiBanSheet", () => ({ AntiBanSheet: () => null }));
vi.mock("./ChannelAiAccess", () => ({ ChannelAiAccess: () => null }));

const listagem: {
  data: ChannelSession[] | undefined;
  isLoading: boolean;
  isError: boolean;
  schemaOutdated: boolean;
} = { data: [], isLoading: false, isError: false, schemaOutdated: false };

vi.mock("@/hooks/channels/useChannelSessions", async (original) => {
  const real = await original<typeof CanaisModule>();
  return { ...real, useChannelSessions: () => listagem };
});

import { ConnectionsClient } from "./ConnectionsClient";
import { RedesSociaisClient } from "./RedesSociaisClient";

function canal(over: Partial<ChannelSession> = {}): ChannelSession {
  // O campo de identificador da sessão no transporte não precisa de valor real
  // neste teste; o cast evita repetir o nome do provider, que a cerca de canais
  // proíbe fora de `lib/channels/`.
  return {
    id: "canal-1",
    display_name: "Vendas",
    phone_number: "5511999999999",
    status: "WORKING",
    status_reason: null,
    last_health_check_at: null,
    last_status_change_at: null,
    daily_message_limit: 250,
    is_warmup_complete: null,
    created_at: "2026-08-01T00:00:00Z",
    ...over,
  } as unknown as ChannelSession;
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

/** O texto que a issue manda mostrar antes de pausar. */
function conferirTextoDoDialogo(texto: string, nome: string) {
  expect(texto).toContain(`Pausar o canal ${nome}?`);
  expect(texto).toContain("Ao pausar, o sistema vai:");
  expect(texto).toContain(
    "tirar as conversas deste canal da caixa de entrada, que deixam de aparecer na tela;",
  );
  expect(texto).toContain(
    "parar o envio de mensagens por este canal; as que chegarem continuam sendo guardadas, fora da tela;",
  );
  expect(texto).toContain("parar a IA, os follow-ups e as automações deste canal.");
  expect(texto).toContain(
    "Nada é apagado: as mensagens, inclusive as que chegarem durante a pausa, voltam a aparecer quando o canal for retomado.",
  );
  expect(texto).toContain("Você realmente quer pausar este canal?");
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  patchMock.mockReset();
  deleteMock.mockReset();
  getMock.mockResolvedValue({ data: {} });
  patchMock.mockResolvedValue({ data: {} });
  listagem.data = [canal()];
  listagem.isLoading = false;
  listagem.isError = false;
  listagem.schemaOutdated = false;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Conexões — pausar pede confirmação", () => {
  it("Pausar abre o diálogo; Cancelar não pausa; Sim, pausar chama a rota de hoje", async () => {
    render(wrap(<ConnectionsClient wahaConfigured={false} />));

    fireEvent.click(screen.getByRole("button", { name: "Pausar Vendas" }));

    const dialogo = await screen.findByTestId("dialogo-pausar-canal");
    conferirTextoDoDialogo(dialogo.textContent ?? "", "Vendas");
    // Nada foi ao servidor só por abrir a pergunta.
    expect(patchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByTestId("dialogo-pausar-canal")).toBeNull());
    expect(patchMock).not.toHaveBeenCalled();
    // O canal continua ativo na tela.
    expect(screen.getByRole("button", { name: "Pausar Vendas" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Pausar Vendas" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sim, pausar" }));

    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith("/api/v1/channel-sessions/canal-1/disabled", {
        disabled: true,
      }),
    );
  });

  it("Retomar continua indo direto, sem diálogo", async () => {
    listagem.data = [canal({ metadata: { disabled: true } })];
    render(wrap(<ConnectionsClient wahaConfigured={false} />));

    fireEvent.click(screen.getByRole("button", { name: "Retomar Vendas" }));

    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith("/api/v1/channel-sessions/canal-1/disabled", {
        disabled: false,
      }),
    );
    expect(screen.queryByTestId("dialogo-pausar-canal")).toBeNull();
  });
});

describe("Redes sociais — a mesma confirmação ao pausar", () => {
  it("Pausar abre o mesmo diálogo e só confirma depois de Sim, pausar", async () => {
    getMock.mockResolvedValue({
      data: {
        configured: true,
        label: "Partner",
        networks: [{ id: "instagram", label: "Instagram" }],
        accounts: [
          {
            id: "a",
            platform: "instagram",
            username: "brand",
            active: true,
            inbox_supported: true,
            channel: { id: "c", status: "WORKING", display_name: null, metadata: {} },
          },
        ],
        orphaned_channels: [],
      },
    });

    render(wrap(<RedesSociaisClient />));

    fireEvent.click(await screen.findByRole("button", { name: "Pausar" }));

    const dialogo = await screen.findByTestId("dialogo-pausar-canal");
    conferirTextoDoDialogo(dialogo.textContent ?? "", "brand");
    expect(patchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByTestId("dialogo-pausar-canal")).toBeNull());
    expect(patchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pausar" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sim, pausar" }));

    await waitFor(() =>
      expect(patchMock).toHaveBeenCalledWith("/api/v1/channel-sessions/c/disabled", {
        disabled: true,
      }),
    );
  });
});
