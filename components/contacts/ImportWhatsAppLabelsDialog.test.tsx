/**
 * O BOTÃO SÓ EXISTE PARA CANAL QUE EXPÕE ETIQUETA (#5296, saída 3).
 *
 * A capacidade é lida da MATRIZ (`whatsappLabels`), nunca do provider: o canal
 * oficial está conectado e ativo, e ainda assim não pode ser oferecido — a
 * pergunta é "este canal tem etiquetas do aplicativo?", e a resposta para a
 * Cloud API é não. O segundo caso prova o gesto inteiro: o clique manda o
 * `channel_session_id` escolhido e o resumo da rota aparece na tela.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHANNEL_CAPABILITIES, DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { ImportWhatsAppLabelsDialog } from "./ImportWhatsAppLabelsDialog";

/**
 * O canal que NÃO tem etiquetas é descoberto pela matriz, não escrito aqui: o
 * lint de canal proíbe nomear provider fora de `lib/channels/`, e a pergunta
 * desta tela é capability (`whatsappLabels`), nunca identidade.
 */
const SEM_ETIQUETAS = (Object.entries(CHANNEL_CAPABILITIES).find(([, c]) => !c.whatsappLabels) ??
  [DEFAULT_CHANNEL_PROVIDER])[0];

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  channelLabel: (c: { display_name?: string | null; phone_number?: string | null }) =>
    c.display_name ?? c.phone_number ?? "número",
  useChannelSessions: () => ({
    data: [
      { id: "canal-app", provider: DEFAULT_CHANNEL_PROVIDER, display_name: "Loja", status: "WORKING" },
      { id: "canal-sem-etiquetas", provider: SEM_ETIQUETAS, display_name: "Oficial", status: "WORKING" },
    ],
    isLoading: false,
    isError: false,
  }),
}));

function montar() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <ImportWhatsAppLabelsDialog open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

describe("ImportWhatsAppLabelsDialog", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("só oferece o número que declara a capability de etiquetas", () => {
    montar();
    // O canal do aplicativo aparece; o oficial, conectado e ativo, não — ele
    // não tem etiquetas do WhatsApp Business para ler.
    expect(screen.getByText(/Loja/)).toBeTruthy();
    expect(screen.queryByText(/Oficial/)).toBeNull();
  });

  it("manda o número escolhido e mostra o resumo que a rota devolve", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            etiquetas_lidas: 3,
            etiquetas_importadas: 2,
            conversas_lidas: 7,
            contatos_com_etiqueta: 4,
            etiquetas_acrescentadas: 5,
            sem_contato: 2,
          },
        }),
        { status: 200 },
      ),
    );
    montar();

    await userEvent.click(screen.getByRole("button", { name: /Importar etiquetas$/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("/api/v1/contacts/import/etiquetas-do-whatsapp");
    expect(JSON.parse(String(init!.body))).toEqual({ channel_session_id: "canal-app" });

    const resumo = await screen.findByTestId("resumo-das-etiquetas-do-whatsapp");
    expect(resumo.textContent).toContain("4 contato(s) com etiqueta acrescentada");
    expect(resumo.textContent).toContain("5 etiqueta(s) acrescentada(s)");
    expect(resumo.textContent).toContain("2 conversa(s) sem contato no CRM");
  });
});
