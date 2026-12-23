/**
 * #6386 — A TELA DE VOZ ESPELHA A EXIGÊNCIA DO ACEITE DO RISCO NO QR.
 *
 * Com `aceiteDoRiscoNoQr.exigir` ligado, o aviso e a caixa "Li e aceito"
 * aparecem antes do botão "Parear chamada de voz", que só é liberado depois do
 * POST em `/api/v1/voice/sessions/qr-risk-acceptance` gravar o aceite com o
 * hash do texto exibido. Desmarcar volta a bloquear; falha vira erro visível.
 * Com a opção desligada ou a prop ausente, o comportamento é o de hoje.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CanalVozClient } from "./CanalVozClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

class StreamFalsa {
  static ultima: StreamFalsa | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  fechada = false;
  constructor(public readonly url: string) {
    StreamFalsa.ultima = this;
  }
  close() {
    this.fechada = true;
  }
}

const TEXTO = "A Meta pode restringir o número ligado por QR Code. Leio e aceito o risco.";
const HASH = "b".repeat(64);
const ACEITE = { exigir: true, texto: TEXTO, textoHash: HASH };

function montar(aceite?: typeof ACEITE) {
  h.get.mockImplementation(async (url: string) => {
    if (url.includes("/voice/opt-in")) return { data: { ligada: true } };
    return {
      data: { configured: true, paired: false, status: "STARTING", jid: null, motivo: null },
    };
  });
  render(
    <CanalVozClient
      wacallsConfigured
      {...(aceite ? { aceiteDoRiscoNoQr: aceite } : {})}
    />,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  StreamFalsa.ultima = null;
  vi.stubGlobal("EventSource", StreamFalsa);
  h.post.mockResolvedValue({ data: {} });
  h.get.mockReset();
});

it("com a exigência ligada, mostra a caixa e só libera 'Parear' depois do POST do aceite", async () => {
  montar(ACEITE);

  const caixa = (await screen.findByRole("checkbox", {
    name: "Li e aceito o aviso de risco acima",
  })) as HTMLInputElement;
  expect(screen.getByText(TEXTO)).toBeTruthy();
  expect(caixa.checked).toBe(false);

  const parear = screen.getByRole("button", {
    name: "Parear chamada de voz",
  }) as HTMLButtonElement;
  expect(parear.disabled).toBe(true);
  const confirmar = screen.getByRole("button", {
    name: "Aceitar e continuar",
  }) as HTMLButtonElement;
  expect(confirmar.disabled).toBe(true);

  fireEvent.click(caixa);
  expect(confirmar.disabled).toBe(false);
  expect(h.post).not.toHaveBeenCalled();
  expect(StreamFalsa.ultima).toBeNull();

  fireEvent.click(confirmar);
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith(
      "/api/v1/voice/sessions/qr-risk-acceptance",
      { texto_hash: HASH },
      expect.anything(),
    ),
  );
  await waitFor(() => expect((screen.getByRole("button", { name: "Parear chamada de voz" }) as HTMLButtonElement).disabled).toBe(false));
  // O aceite foi gravado, mas o pareamento ainda não saiu sozinho.
  expect(StreamFalsa.ultima).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Parear chamada de voz" }));
  await waitFor(() => expect(StreamFalsa.ultima).not.toBeNull());
  StreamFalsa.ultima!.onopen!();
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/voice/sessions/pair", {}),
  );
});

it("desmarcar depois de aceitar volta a bloquear o 'Parear' sem abrir a stream", async () => {
  montar(ACEITE);

  const caixa = (await screen.findByRole("checkbox", {
    name: "Li e aceito o aviso de risco acima",
  })) as HTMLInputElement;
  fireEvent.click(caixa);
  fireEvent.click(screen.getByRole("button", { name: "Aceitar e continuar" }));
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Parear chamada de voz" }) as HTMLButtonElement).disabled).toBe(false),
  );

  fireEvent.click(caixa);
  expect((screen.getByRole("button", { name: "Parear chamada de voz" }) as HTMLButtonElement).disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Aceitar e continuar" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(StreamFalsa.ultima).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Parear chamada de voz" }));
  expect(StreamFalsa.ultima).toBeNull();
});

it("falha ao registrar o aceite mostra erro visível e mantém o 'Parear' bloqueado", async () => {
  h.post.mockRejectedValueOnce(new Error("sem rede"));
  montar(ACEITE);

  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Li e aceito o aviso de risco acima" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Aceitar e continuar" }));

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "Não foi possível registrar o aceite",
    ),
  );
  expect((screen.getByRole("button", { name: "Parear chamada de voz" }) as HTMLButtonElement).disabled).toBe(true);
});

it("com a exigência desligada, o fluxo e o visual são os de hoje", async () => {
  montar({ ...ACEITE, exigir: false });

  const parear = (await screen.findByRole("button", {
    name: "Parear chamada de voz",
  })) as HTMLButtonElement;
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText(TEXTO)).toBeNull();
  expect(parear.disabled).toBe(false);

  fireEvent.click(parear);
  await waitFor(() => expect(StreamFalsa.ultima).not.toBeNull());
  StreamFalsa.ultima!.onopen!();
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/voice/sessions/pair", {}),
  );
  expect(h.post).not.toHaveBeenCalledWith(
    "/api/v1/voice/sessions/qr-risk-acceptance",
    expect.anything(),
    expect.anything(),
  );
});

it("com a prop ausente, o fluxo e o visual são os de hoje", async () => {
  montar();

  const parear = (await screen.findByRole("button", {
    name: "Parear chamada de voz",
  })) as HTMLButtonElement;
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(parear.disabled).toBe(false);

  fireEvent.click(parear);
  await waitFor(() => expect(StreamFalsa.ultima).not.toBeNull());
  StreamFalsa.ultima!.onopen!();
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/voice/sessions/pair", {}),
  );
});
