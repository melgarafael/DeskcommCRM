/**
 * A TELA DE CONEXÕES NÃO PODE DIZER "está tudo bem" COM O WEBHOOK NO DOMÍNIO
 * ANTIGO (#2863).
 *
 * O autor trocou o `DOMAIN` da instalação, as assinaturas ficaram no endereço
 * antigo e os dois canais continuaram dizendo `WORKING`. O cartão tem de mostrar
 * o desalinhamento com as duas origens, oferecer a ressincronização e — quando
 * ela não for possível — dizer isso em vez de prometer a ação.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { RedesSociaisClient } from "./RedesSociaisClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post, delete: h.remove } }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("./ChannelAiAccess", () => ({ ChannelAiAccess: () => <div>IA pausada</div> }));

const DESALINHADO = {
  status: "webhook_desalinhado",
  motivo: "origem_diferente",
  origem_registrada: "https://crm.antigo.com",
  origem_atual: "https://crm.novo.com",
  pode_ressincronizar: true,
} as const;

function resposta(webhook: unknown, statusEfetivo: string) {
  return {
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
          channel: {
            id: "c",
            status: "WORKING",
            status_efetivo: statusEfetivo,
            webhook,
            metadata: {},
          },
        },
      ],
      orphaned_channels: [],
    },
  };
}

function mount() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RedesSociaisClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("com o webhook no domínio antigo, o cartão avisa em vez de dizer que recebe", async () => {
  h.get.mockResolvedValue(resposta(DESALINHADO, "WEBHOOK_DESALINHADO"));
  h.post.mockResolvedValue({ data: { channel_id: "c", resynced: true } });
  mount();

  const alerta = await screen.findByRole("alert");
  expect(alerta.textContent).toContain("https://crm.antigo.com");
  expect(alerta.textContent).toContain("https://crm.novo.com");
  expect(
    screen.queryByText("Recebimento configurado. Novas mensagens entram na caixa de entrada."),
  ).toBeNull();
  expect(screen.getByText("Webhook desalinhado")).toBeTruthy();

  // A ação continua oferecida, e é ela que grava o endereço atual.
  fireEvent.click(screen.getByRole("button", { name: "Ressincronizar webhook" }));
  await vi.waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/social", {
      action: "resync",
      account_id: "a",
    }),
  );
});

it("sem assinatura no provedor, o aviso aparece e a ação não é oferecida", async () => {
  h.get.mockResolvedValue(
    resposta(
      {
        status: "webhook_sem_assinatura",
        motivo: "assinatura_ausente",
        origem_registrada: null,
        origem_atual: "https://crm.novo.com",
        pode_ressincronizar: false,
      },
      "WEBHOOK_SEM_ASSINATURA",
    ),
  );
  mount();

  const alerta = await screen.findByRole("alert");
  expect(alerta.textContent).toContain("Não existe assinatura de webhook");
  expect(screen.getByText("Webhook sem assinatura")).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Ressincronizar webhook" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

it("todas as frases do aviso têm espanhol no dicionário", () => {
  const frases = [
    "Webhook desalinhado",
    "Webhook sem assinatura",
    "Webhook desligado",
    "Webhook não verificado",
    "O webhook deste canal está registrado em {registrado} e a instalação agora responde em {atual}. As mensagens novas não chegam até a assinatura ser atualizada.",
    "Não existe assinatura de webhook no provedor para este canal, então as mensagens novas não chegam. Não é possível ressincronizar pela tela: refaça a conexão do canal.",
    "O provedor desativou o webhook deste canal. As mensagens novas não chegam até a assinatura ser reativada no painel do provedor.",
    "Não foi possível verificar o endereço do webhook deste canal agora. Confira novamente em instantes.",
  ];
  for (const frase of frases) expect(DICIONARIO[frase]?.es, frase).toBeTruthy();
});
