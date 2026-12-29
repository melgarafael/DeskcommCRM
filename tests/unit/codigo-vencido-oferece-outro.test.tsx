/**
 * O código do WhatsApp vence em menos de 3 minutos, e quem ainda não conectou tem
 * de ler «venceu, gere outro» — e conseguir gerar outro.
 *
 * O caso (26/12/2026): quem pedia o código no celular e o deixava vencer lia, três
 * minutos depois, que «o serviço de WhatsApp desta instalação não respondeu». O
 * serviço tinha respondido: a expiração ARQUIVA o intento (#3416), a
 * leitura passa a dizer `NOT_STARTED`, e a tela lia isso como falha. Em Conexões a
 * mesma expiração dizia «este número foi desvinculado», e o botão de gerar outro
 * recebia 409 porque reconectar um canal arquivado é recusado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as CanaisModule from "@/hooks/channels/useChannelSessions";
import { ApiError } from "@/lib/api/types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/app/actions/onboarding/skipWhatsapp", () => ({ skipWhatsapp: vi.fn(), markWhatsappConfigured: vi.fn() }));
vi.mock("@/components/connections/CanalOficialClient", () => ({ CanalOficialClient: () => null }));
vi.mock("@/components/connections/CanalParceiroClient", () => ({ CanalParceiroClient: () => null }));
vi.mock("@/components/connections/AntiBanSheet", () => ({ AntiBanSheet: () => null }));
vi.mock("@/hooks/channels/usePacingKnobs", () => ({ usePacingKnobs: () => ({ data: { items: [] } }) }));
vi.mock("@/hooks/channels/useChannelSessions", async (original) => ({
  ...(await original<typeof CanaisModule>()),
  useChannelSessions: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

import { ConnectWhatsappClient } from "@/app/onboarding/connect-whatsapp/_client";
import { ConnectionsClient } from "@/components/connections/ConnectionsClient";

const VENCEU = "O código expirou antes de alguém escanear. É normal — ele vale só alguns minutos.";
const TELEFONE = "Telefone com código do país e DDD";
const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Escolhe o código, digita o telefone e pede. */
async function pedirCodigo() {
  fireEvent.click(screen.getByRole("button", { name: "Conectar por código" }));
  fireEvent.change(screen.getByLabelText(TELEFONE), { target: { value: "+503 7000 0000" } });
  fireEvent.click(screen.getByRole("button", { name: "Gerar código" }));
  await passar(0);
  expect(screen.getByText("ABCD-1234")).toBeTruthy();
}
const telefoneNaTela = () => (screen.getByLabelText(TELEFONE) as HTMLInputElement).value;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("no primeiro acesso", () => {
  const CANAL = { session: "org_x", channel_session_id: "canal-1" };
  let leitura: Record<string, unknown>;
  const chamadas: string[] = [];

  beforeEach(() => {
    leitura = { ...CANAL, status: "SCAN_QR_CODE" };
    chamadas.length = 0;
    api.post.mockResolvedValue({ data: { code: "ABCD-1234" } });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        chamadas.push(url);
        leitura = { ...CANAL, status: "SCAN_QR_CODE" };
      }
      return { ok: true, status: 200, json: async () => ({ data: leitura }) };
    });
    render(<ConnectWhatsappClient wahaConfigured sessionName="org_x" oficialPodeReceber={false} />);
  });

  it("código vencido diz que venceu, e o próximo sai com o telefone já escrito", async () => {
    fireEvent.click(screen.getByRole("radio", { name: /Uso o WhatsApp no celular/ }));
    await passar(0);
    await pedirCodigo();

    leitura = { status: "NOT_STARTED", session: null };
    await passar(3_100);
    expect(screen.getByText(VENCEU)).toBeTruthy();
    expect(screen.queryByText(/não respondeu/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Gerar outro código" }));
    await passar(0);
    expect(chamadas.at(-1)).toContain("restart=1");
    expect(telefoneNaTela()).toBe("+503 7000 0000");
  });

  it("controle: sem código nenhum na tela, `NOT_STARTED` continua sendo falha do serviço", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => ({ data: { status: "NOT_STARTED", session: null } }) }));
    fireEvent.click(screen.getByRole("radio", { name: /Uso o WhatsApp no celular/ }));
    await passar(3_100);
    expect(screen.queryByText(VENCEU)).toBeNull();
    expect(screen.getByText(/não respondeu\. Ele roda/)).toBeTruthy();
  });
});

describe("em Conexões", () => {
  it("código vencido não diz «desvinculado», e gerar outro abre uma conexão nova no mesmo diálogo", async () => {
    let estado = "SCAN_QR_CODE";
    let criadas = 0;
    api.get.mockImplementation(async () => ({ data: { status: estado } }));
    api.post.mockImplementation(async (url: string) => {
      if (url.endsWith("/pairing-code")) return { data: { code: "ABCD-1234" } };
      if (url.endsWith("/reconnect")) throw new ApiError(409, "channel_archived", undefined, "req");
      criadas += 1;
      estado = "SCAN_QR_CODE";
      return { data: { id: `canal-${criadas}` } };
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ConnectionsClient wahaConfigured />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Conectar novo WhatsApp" }));
    await passar(0);
    await pedirCodigo();

    estado = "FAILED";
    await passar(3_100);
    expect(screen.getByText(VENCEU)).toBeTruthy();
    expect(screen.queryByText(/desvinculado/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Gerar outro código" }));
    await passar(3_100);
    expect(criadas).toBe(2);
    expect(telefoneNaTela()).toBe("+503 7000 0000");
  });
});
