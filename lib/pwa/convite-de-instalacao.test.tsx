// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EstadoDoApp } from "./estado-da-instalacao";

vi.mock("@/lib/notifications/service_worker", () => ({
  ensureNotifyServiceWorker: vi.fn(async () => ({})),
}));

import { modoDoConvite, useConviteDeInstalacao } from "./convite-de-instalacao";

describe("modoDoConvite", () => {
  const todos: Record<EstadoDoApp, "pedido" | "passos" | null> = {
    "sem-https": null,
    instalado: null,
    "iphone-embutido": null,
    "android-embutido": null,
    "sem-sw": null,
    iphone: "passos",
    "iphone-outro-navegador": "passos",
    "android-botao": "pedido",
    "android-menu": null,
    outro: null,
  };

  it.each(Object.entries(todos))("%s -> %s", (estado, esperado) => {
    expect(modoDoConvite(estado as EstadoDoApp, false)).toBe(esperado);
  });

  it("sem aparelho lido ainda: sem convite", () => {
    expect(modoDoConvite(null, false)).toBeNull();
  });

  it("depois de appinstalled some, mesmo num estado que convidaria", () => {
    expect(modoDoConvite("android-botao", true)).toBeNull();
    expect(modoDoConvite("iphone", true)).toBeNull();
  });
});

const UA_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const UA_COMPUTADOR =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function aparelho(ua: string, standalone = false) {
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: ua });
  Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
  window.matchMedia = ((consulta: string) => ({
    matches: standalone && consulta.includes("standalone"),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => aparelho(UA_COMPUTADOR));
afterEach(cleanup);

describe("useConviteDeInstalacao", () => {
  it("iPhone no Safari: convida com o passo a passo", async () => {
    aparelho(UA_IPHONE);
    const { result } = renderHook(() => useConviteDeInstalacao());
    await waitFor(() => expect(result.current).toBe("passos"));
  });

  it("computador sem pedido do navegador: sem convite", async () => {
    const { result } = renderHook(() => useConviteDeInstalacao());
    await act(async () => {});
    expect(result.current).toBeNull();
  });

  it("já aberto como aplicativo instalado: sem convite", async () => {
    aparelho(UA_IPHONE, true);
    const { result } = renderHook(() => useConviteDeInstalacao());
    await act(async () => {});
    expect(result.current).toBeNull();
  });

  it("com o pedido do navegador convida a abrir o diálogo, e some em appinstalled", async () => {
    const { result } = renderHook(() => useConviteDeInstalacao());
    await act(async () => {});
    expect(result.current).toBeNull();

    act(() => {
      const pedido = new Event("beforeinstallprompt") as Event & { prompt?: () => Promise<void> };
      pedido.prompt = async () => undefined;
      window.dispatchEvent(pedido);
    });
    await waitFor(() => expect(result.current).toBe("pedido"));

    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    expect(result.current).toBeNull();
  });

  it("aparelho ilegível (sem matchMedia): sem convite e sem erro", async () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia;
    const { result } = renderHook(() => useConviteDeInstalacao());
    await act(async () => {});
    expect(result.current).toBeNull();
  });
});
