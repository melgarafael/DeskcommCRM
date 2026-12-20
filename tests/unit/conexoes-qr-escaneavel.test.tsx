/**
 * Central de Conexões — o caminho DE VOLTA ao QR.
 *
 * Três becos sem saída medidos na instalação real (piloto Apex, 10/11/2026):
 *
 *  1. Um canal em `SCAN_QR_CODE` mostrava o selo "Escaneie o QR" — um rótulo
 *     que parece botão e não faz nada quando clicado. Quem está pareando não
 *     tem para onde ir a partir dele.
 *  2. A faixa de conexão caída dizia "Escanear o QR" e linkava para a própria
 *     Central de Conexões — inclusive quando a pessoa JÁ ESTAVA nela. O clique
 *     navegava para a página em que estava.
 *  3. Um número que NUNCA pareou (`phone_number` null) em FAILED/STOPPED não
 *     tinha caminho de volta: o start suave devolve o mesmo FAILED sem nunca
 *     passar por `SCAN_QR_CODE` (o buraco descrito na rota de reconectar), e o
 *     `force` — o único que devolve um QR — morava escondido dentro do diálogo
 *     de pareamento, que só abria depois de uma tentativa suave fracassada.
 *
 * A régua do `force`: DESCARTA a credencial de forma irreversível, então é
 * oferecido só a quem NUNCA pareou (`phone_number` null) — um canal com
 * telefone tem credencial guardada, e reescaneá-la à toa não é devesse. A
 * guarda vive em DOIS lugares (render do botão e clique), porque a UI pode
 * mudar e a guarda não.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type * as CanaisModule from "@/hooks/channels/useChannelSessions";
import type { ChannelSession } from "@/hooks/channels/useChannelSessions";
import { ApiError } from "@/lib/api/types";

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...a: unknown[]) => getMock(...a),
    post: (...a: unknown[]) => postMock(...a),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (m: string) => toastSuccess(m),
    error: (m: string, o?: unknown) => toastError(m, o),
  },
}));

vi.mock("@/hooks/channels/usePacingKnobs", () => ({
  usePacingKnobs: () => ({ data: { items: [] } }),
}));

vi.mock("@/components/connections/AntiBanSheet", () => ({ AntiBanSheet: () => null }));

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

import { ConnectionsClient } from "@/components/connections/ConnectionsClient";
import { qrDaUrl } from "@/components/connections/ConexoesShell";

function canal(over: Partial<ChannelSession> = {}): ChannelSession {
  return {
    id: "canal-1",
    waha_session_name: "org_1111_aaa",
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
  };
}

/** As consultas que a tela e o diálogo de pareamento fazem, roteadas por URL. */
function getPorUrl(status = "SCAN_QR_CODE") {
  getMock.mockImplementation((url: unknown) => {
    const alvo = String(url);
    if (alvo === "/api/v1/settings/routing/channels") {
      return Promise.resolve({ data: { data: { channels: [] } } });
    }
    if (alvo === "/api/v1/channel-sessions/canal-1") {
      return Promise.resolve({ data: { status } });
    }
    return Promise.reject(new Error(`GET inesperado: ${alvo}`));
  });
}

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  getMock.mockReset();
  postMock.mockReset();
  toastError.mockReset();
  toastSuccess.mockReset();
  listagem.data = [canal()];
  listagem.isLoading = false;
  listagem.isError = false;
  listagem.schemaOutdated = false;
  getPorUrl();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("o selo SCAN_QR_CODE é um botão, não um rótulo", () => {
  it("canal aguardando pareamento abre o diálogo do QR pelo próprio selo", async () => {
    listagem.data = [canal({ status: "SCAN_QR_CODE" })];

    render(wrap(<ConnectionsClient wahaConfigured />));

    const botao = screen.getByRole("button", { name: "Mostrar o QR" });
    fireEvent.click(botao);

    // O diálogo pergunta ao transporte o estado da sessão e desenha o QR do
    // momento — não um rótulo parado.
    await waitFor(() =>
      expect(getMock).toHaveBeenCalledWith("/api/v1/channel-sessions/canal-1"),
    );
    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
  });

  it("canal conectado continua com selo de leitura, sem botão de QR", () => {
    render(wrap(<ConnectionsClient wahaConfigured />));

    expect(screen.queryByRole("button", { name: "Mostrar o QR" })).toBeNull();
  });
});

describe("nunca pareado em FAILED/STOPPED tem o caminho de volta", () => {
  it("FAILED sem credencial oferece Gerar novo QR e força com { force: true }", async () => {
    listagem.data = [canal({ phone_number: null, display_name: null, status: "FAILED" })];

    render(wrap(<ConnectionsClient wahaConfigured />));

    postMock.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "Gerar novo QR" }));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith("/api/v1/channel-sessions/canal-1/reconnect", {
        force: true,
      }),
    );
    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
  });

  it("STOPPED sem credencial oferece o mesmo", () => {
    listagem.data = [canal({ phone_number: null, display_name: null, status: "STOPPED" })];

    render(wrap(<ConnectionsClient wahaConfigured />));

    expect(screen.getByRole("button", { name: "Gerar novo QR" })).toBeVisible();
  });

  it.each(["FAILED", "STOPPED"] as const)("canal PAREADO em %s NÃO oferece o force — a credencial é dele", (status) => {
    listagem.data = [canal({ status })];

    render(wrap(<ConnectionsClient wahaConfigured />));

    expect(screen.queryByRole("button", { name: "Gerar novo QR" })).toBeNull();
    // O caminho para um pareado é o suave, que preserva a credencial.
    expect(screen.getByRole("button", { name: "Reconectar" })).toBeVisible();
  });

  it("canal oficial (sem sessão no transporte) não oferece nenhum dos dois", () => {
    listagem.data = [canal({ waha_session_name: null, phone_number: null, status: "FAILED" })];

    render(wrap(<ConnectionsClient wahaConfigured />));

    expect(screen.queryByRole("button", { name: "Gerar novo QR" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reconectar" })).toBeNull();
  });
});

describe("falha ao gravar o estado no CRM mostra a mensagem própria e o ID", () => {
  const FRASE =
    "O WhatsApp respondeu, mas não conseguimos salvar o estado da conexão. Tente de novo; se repetir, veja o log do app com o código abaixo.";
  const erroDeSincronia = (requestId: string) =>
    new ApiError(502, "connection_sync_failed", undefined, requestId, FRASE);

  it("pelo botão Reconectar", async () => {
    listagem.data = [canal({ status: "FAILED" })];
    postMock.mockRejectedValue(erroDeSincronia("req-reconectar"));

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(FRASE, { description: "ID: req-reconectar" }),
    );
  });

  it("pelo Gerar novo QR da lista", async () => {
    listagem.data = [canal({ phone_number: null, display_name: null, status: "FAILED" })];
    postMock.mockRejectedValue(erroDeSincronia("req-lista"));

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Gerar novo QR" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(FRASE, { description: "ID: req-lista" }),
    );
  });

  it("pelo Gerar novo QR do diálogo de pareamento", async () => {
    listagem.data = [canal({ status: "SCAN_QR_CODE" })];
    getPorUrl("FAILED");
    postMock.mockRejectedValue(erroDeSincronia("req-dialogo"));

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Mostrar o QR" }));
    fireEvent.click(await screen.findByRole("button", { name: "Gerar novo QR" }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(FRASE, { description: "ID: req-dialogo" }),
    );
  });
});

describe("deep-link ?qr=<id> abre o pareamento direto", () => {
  it("qrInicial abre o diálogo na montagem, sem clique nenhum", async () => {
    render(wrap(<ConnectionsClient wahaConfigured qrInicial="canal-1" />));

    // É o destino da faixa "Escanear o QR": o clique tem que mostrar o QR, e
    // não a lista em que o selo costumava ser um rótulo morto.
    await waitFor(() =>
      expect(getMock).toHaveBeenCalledWith("/api/v1/channel-sessions/canal-1"),
    );
    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
  });

  it("sem qrInicial a tela começa na lista, como sempre", () => {
    render(wrap(<ConnectionsClient wahaConfigured />));

    expect(screen.queryByAltText("QR Code para conectar WhatsApp")).toBeNull();
  });
});

describe("?qr= com a Central já aberta (navegação suave, sem remontar)", () => {
  it("o qrInicial que chega depois da montagem abre o QR", async () => {
    const { rerender } = render(wrap(<ConnectionsClient wahaConfigured />));
    rerender(wrap(<ConnectionsClient wahaConfigured qrInicial="canal-1" />));

    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
  });

  it("fechar tira o ?qr= e o segundo clique na faixa abre de novo", async () => {
    const fechou = vi.fn();
    const { rerender } = render(
      wrap(<ConnectionsClient wahaConfigured qrInicial="canal-1" aoFecharQrInicial={fechou} />),
    );
    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(fechou).toHaveBeenCalledTimes(1));

    // O que a Shell faz ao receber o aviso: a URL perde o ?qr=.
    rerender(wrap(<ConnectionsClient wahaConfigured aoFecharQrInicial={fechou} />));
    expect(screen.queryByAltText("QR Code para conectar WhatsApp")).toBeNull();

    rerender(wrap(<ConnectionsClient wahaConfigured qrInicial="canal-1" aoFecharQrInicial={fechou} />));
    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
  });
});

describe("o ?qr= só aceita id de canal", () => {
  it("UUID passa", () => {
    expect(qrDaUrl("3f2b8c1e-9a4d-4e7f-b6c5-0d1e2f3a4b5c")).toBe("3f2b8c1e-9a4d-4e7f-b6c5-0d1e2f3a4b5c");
  });

  it.each([null, "", "canal-1", "../x", "3f2b8c1e-9a4d-4e7f-b6c5-0d1e2f3a4b5c/extra"])("%s não abre nada", (v) => {
    expect(qrDaUrl(v)).toBeUndefined();
  });
});

/** As chamadas à reconexão forçada (stop + LOGOUT + start) feitas até aqui. */
function forcadas() {
  return postMock.mock.calls.filter(
    ([, corpo]) => (corpo as { force?: boolean } | undefined)?.force === true,
  );
}

describe("Reconectar número já pareado não fica para sempre em «Preparando o código…»", () => {
  it("passado o prazo em STARTING, a janela mostra a saída e o clique força uma vez", async () => {
    vi.useFakeTimers();
    // O cenário medido: número PAREADO, que o Reconectar manda para STARTING.
    // O cartão não oferece «Gerar novo QR» nesse caso (a guarda de phone_number
    // é de propósito) — a saída forçada só pode vir da própria janela do QR.
    listagem.data = [canal({ status: "WORKING", phone_number: "5511999999999" })];
    getPorUrl("STARTING");
    postMock.mockResolvedValue({});

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // Antes do prazo a janela ainda espera o código e não oferece saída nenhuma:
    // apertar o force cedo custaria a credencial sem motivo.
    expect(screen.getByText(/Preparando o código/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Gerar novo QR" })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    // Passado o prazo, o texto explica o que houve e o botão existe.
    expect(screen.getByText(/não subiu depois do tempo de espera/)).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gerar novo QR" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    // O primeiro clique só pergunta: o force descarta o pareamento (#6639).
    expect(screen.getByText(/Desconectar este número e gerar um QR novo\?/)).toBeVisible();
    expect(forcadas()).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    // O Confirmar chega à reconexão forçada (stop + LOGOUT + start) uma vez só.
    expect(forcadas()).toHaveLength(1);
    expect(forcadas()[0]).toEqual(["/api/v1/channel-sessions/canal-1/reconnect", { force: true }]);
  });

  it("Cancelar na confirmação não desconecta o número e volta ao aviso", async () => {
    vi.useFakeTimers();
    listagem.data = [canal({ status: "WORKING", phone_number: "5511999999999" })];
    getPorUrl("STARTING");
    postMock.mockResolvedValue({});

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Reconectar" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gerar novo QR" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(forcadas(), "o Cancelar chamou a reconexão forçada").toHaveLength(0);
    expect(screen.queryByText(/Desconectar este número e gerar um QR novo\?/)).toBeNull();
    expect(screen.getByRole("button", { name: "Gerar novo QR" })).toBeVisible();
  });

  it("CONTROLE: SCAN_QR_CODE antes do prazo continua mostrando o QR, sem a saída forçada", async () => {
    listagem.data = [canal({ status: "SCAN_QR_CODE" })];

    render(wrap(<ConnectionsClient wahaConfigured />));
    fireEvent.click(screen.getByRole("button", { name: "Mostrar o QR" }));

    expect(await screen.findByAltText("QR Code para conectar WhatsApp")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Gerar novo QR" })).toBeNull();
  });
});
