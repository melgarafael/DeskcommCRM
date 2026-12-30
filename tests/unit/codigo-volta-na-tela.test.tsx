/**
 * No celular, ir ao WhatsApp digitar o código fecha a página quando ela foi aberta de
 * dentro do próprio WhatsApp. Ao voltar, o assistente perguntava de novo como conectar e
 * pedia outro código, e o novo anulava o que estava sendo digitado.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/app/actions/onboarding/skipWhatsapp", () => ({ skipWhatsapp: vi.fn(), markWhatsappConfigured: vi.fn() }));
vi.mock("@/components/connections/CanalOficialClient", () => ({ CanalOficialClient: () => null }));
vi.mock("@/components/connections/CanalParceiroClient", () => ({ CanalParceiroClient: () => null }));

import { ConnectWhatsappClient } from "@/app/onboarding/connect-whatsapp/_client";
import { PairingOptions } from "@/components/connections/PairingOptions";

const TELEFONE = "Telefone com código do país e DDD";
const PERGUNTA = "Como você já usa esse número?";
const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
let leitura: Record<string, unknown>;

const abrir = async () => {
  render(<ConnectWhatsappClient wahaConfigured sessionName="org_x" oficialPodeReceber={false} />);
  await passar(0);
};
async function pedirCodigo() {
  fireEvent.click(screen.getByRole("radio", { name: /Uso o WhatsApp no celular/ }));
  await passar(0);
  fireEvent.click(screen.getByRole("button", { name: "Conectar por código" }));
  fireEvent.change(screen.getByLabelText(TELEFONE), { target: { value: "+503 7000 0000" } });
  fireEvent.click(screen.getByRole("button", { name: "Gerar código" }));
  await passar(0);
  expect(screen.getByText("ABCD-1234")).toBeTruthy();
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.clearAllMocks();
  leitura = { session: "org_x", channel_session_id: "canal-1", status: "SCAN_QR_CODE" };
  api.post.mockResolvedValue({ data: { code: "ABCD-1234" } });
  vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => ({ data: leitura }) }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("quem volta do WhatsApp", () => {
  it("⭐ encontra o MESMO código e o telefone, sem pedir outro", async () => {
    await abrir();
    await pedirCodigo();
    cleanup();
    await passar(60_000);
    await abrir();
    expect(screen.queryByText(PERGUNTA)).toBeNull();
    expect(screen.getByText("ABCD-1234")).toBeTruthy();
    expect((screen.getByLabelText(TELEFONE) as HTMLInputElement).value).toBe("+503 7000 0000");
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("⭐ depois de a sessão sair da espera, o código velho não reaparece", async () => {
    await abrir();
    await pedirCodigo();
    leitura = { ...leitura, status: "NOT_STARTED", channel_session_id: undefined };
    await passar(3_000);
    cleanup();
    await abrir();
    expect(screen.getByText(PERGUNTA)).toBeTruthy();
  });

  it("depois de vencer, a tela pergunta de novo", async () => {
    await abrir();
    await pedirCodigo();
    cleanup();
    await passar(161_000);
    await abrir();
    expect(screen.getByText(PERGUNTA)).toBeTruthy();
    // E o telefone da pessoa não continua guardado no aparelho.
    expect(localStorage.length).toBe(0);
  });

  it("o código de um número não aparece na conexão de outro", async () => {
    await abrir();
    await pedirCodigo();
    cleanup();
    render(<PairingOptions sessionId="canal-2" qr={<div>QR do outro</div>} />);
    expect(screen.getByText("QR do outro")).toBeTruthy();
    expect(screen.queryByText("ABCD-1234")).toBeNull();
  });
});
