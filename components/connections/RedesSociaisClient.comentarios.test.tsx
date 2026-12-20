/**
 * O CARTÃO DA CONEXÃO AVISA QUE FALTA RESSINCRONIZAR PARA RECEBER COMENTÁRIOS
 * (#6317).
 *
 * Conexões criadas antes do #6283 têm a assinatura de webhook sem
 * `comment.received`. O cartão não pode dizer que o recebimento está completo:
 * mostra o aviso de ressincronizar; a conexão nova, com a lista atual gravada
 * em `metadata.social_webhook_events`, não mostra esse aviso.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { RedesSociaisClient } from "./RedesSociaisClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post, delete: h.remove } }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("./ChannelAiAccess", () => ({ ChannelAiAccess: () => <div>IA pausada</div> }));

const EVENTOS_ATUAIS = [
  "message.received",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  "comment.received",
];

function resposta(metadataAntiga: Record<string, unknown>, metadataAtual: Record<string, unknown>) {
  return {
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "instagram", label: "Instagram" }],
      accounts: [
        {
          id: "a",
          platform: "instagram",
          username: "antiga",
          active: true,
          inbox_supported: true,
          channel: {
            id: "c-antiga",
            status: "WORKING",
            status_efetivo: "WORKING",
            webhook: {
              status: "alinhado",
              motivo: null,
              origem_registrada: "https://crm.exemplo.com",
              origem_atual: "https://crm.exemplo.com",
              pode_ressincronizar: false,
            },
            metadata: metadataAntiga,
          },
        },
        {
          id: "b",
          platform: "instagram",
          username: "atual",
          active: true,
          inbox_supported: true,
          channel: {
            id: "c-atual",
            status: "WORKING",
            status_efetivo: "WORKING",
            webhook: {
              status: "alinhado",
              motivo: null,
              origem_registrada: "https://crm.exemplo.com",
              origem_atual: "https://crm.exemplo.com",
              pode_ressincronizar: false,
            },
            metadata: metadataAtual,
          },
        },
      ],
      orphaned_channels: [],
    },
  };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("conexão antiga mostra o aviso de ressincronizar para receber comentários; a atual não", async () => {
  h.get.mockResolvedValue(
    resposta(
      { social_webhook_id: "wh-antigo" },
      { social_webhook_id: "wh-atual", social_webhook_events: EVENTOS_ATUAIS },
    ),
  );
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RedesSociaisClient />
    </QueryClientProvider>,
  );

  const antiga = await screen.findByRole("heading", { name: "antiga" });
  const cartaoAntigo = antiga.closest("[data-conta]") as HTMLElement | null;
  expect(cartaoAntigo).not.toBeNull();
  expect(
    within(cartaoAntigo!).getByText("Ressincronize o webhook para receber comentários."),
  ).toBeInTheDocument();

  const atual = screen.getByRole("heading", { name: "atual" });
  const cartaoAtual = atual.closest("[data-conta]") as HTMLElement | null;
  expect(cartaoAtual).not.toBeNull();
  expect(
    within(cartaoAtual!).queryByText("Ressincronize o webhook para receber comentários."),
  ).toBeNull();
});

it("canal de comentário do YouTube não mostra o aviso de ressincronizar", async () => {
  h.get.mockResolvedValue({
    data: {
      configured: true,
      label: "Partner",
      networks: [{ id: "youtube", label: "YouTube" }],
      accounts: [
        {
          id: "y",
          platform: "youtube",
          username: "canal",
          active: true,
          inbox_supported: false,
          comentarios_supported: true,
          channel: {
            id: "c-youtube",
            status: "WORKING",
            status_efetivo: "WORKING",
            webhook: null,
            canal_de_comentarios: true,
            metadata: { canal_de_comentarios: true },
          },
        },
      ],
      orphaned_channels: [],
    },
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RedesSociaisClient />
    </QueryClientProvider>,
  );

  const canal = await screen.findByRole("heading", { name: "canal" });
  const cartao = canal.closest("[data-conta]") as HTMLElement | null;
  expect(cartao).not.toBeNull();
  expect(within(cartao!).getByText("Ler comentários do vídeo")).toBeInTheDocument();
  expect(
    within(cartao!).queryByText("Ressincronize o webhook para receber comentários."),
  ).toBeNull();
});
