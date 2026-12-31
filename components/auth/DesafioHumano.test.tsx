import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_KEY } from "@/lib/theme";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/signInWithPassword", () => ({ signInWithPassword: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const DESAFIO = { provedor: "turnstile" as const, chavePublica: "1x00000000000000000000AA" };
const janela = window as unknown as Record<string, unknown>;

let opcoes: Record<string, (v?: string) => void> & { sitekey?: unknown; action?: unknown; theme?: unknown };
const api = { render: vi.fn(), remove: vi.fn() };

function script(): HTMLScriptElement | null {
  return document.head.querySelector<HTMLScriptElement>('script[src*="challenges.cloudflare.com"]');
}
async function carregarScript() {
  await act(async () => {
    (janela.aoCarregarCaptcha_turnstile as () => void)();
  });
}

async function comTema() {
  const { ThemeProvider, useTheme } = await import("@/lib/theme");
  function Trocar() {
    const { toggle } = useTheme();
    return <button onClick={toggle}>Trocar tema</button>;
  }
  return function ComTema({ children }: { children: ReactNode }) {
    return (
      <ThemeProvider>
        {children}
        <Trocar />
      </ThemeProvider>
    );
  };
}

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
  vi.clearAllMocks();
  document.head.querySelectorAll("script").forEach((s) => s.remove());
  janela.turnstile = api;
  janela.hcaptcha = api;
  api.render.mockImplementation((_el: HTMLElement, o: typeof opcoes) => {
    opcoes = o;
    return "w1";
  });
});
afterEach(() => {
  delete janela.turnstile;
  delete janela.hcaptcha;
  window.localStorage.clear();
});

describe("o desafio", () => {
  it("entrega o token, perde no vencimento e desmonta o widget", async () => {
    const { DesafioHumano } = await import("./DesafioHumano");
    const aoMudar = vi.fn();
    const tela = render(<DesafioHumano {...DESAFIO} aoMudar={aoMudar} />, { wrapper: await comTema() });
    await carregarScript();

    expect(opcoes.sitekey).toBe(DESAFIO.chavePublica);
    expect(opcoes.action).toBe("login");
    act(() => opcoes.callback!("tok"));
    expect(aoMudar).toHaveBeenLastCalledWith("tok");
    act(() => opcoes["expired-callback"]!());
    expect(aoMudar).toHaveBeenLastCalledWith(null);

    tela.unmount();
    expect(api.remove).toHaveBeenCalledWith("w1");
  });

  it("script bloqueado: explica e deixa tentar de novo", async () => {
    const { DesafioHumano } = await import("./DesafioHumano");
    render(<DesafioHumano {...DESAFIO} aoMudar={vi.fn()} />, { wrapper: await comTema() });
    await act(async () => {
      script()!.onerror!(new Event("error"));
    });
    expect(screen.getByRole("alert").textContent).toContain("A verificação não carregou");
    expect(script()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await carregarScript();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.render).toHaveBeenCalledTimes(1);
  });
});

describe("o tema da tela", () => {
  it.each([
    ["turnstile", "dark"],
    ["turnstile", "light"],
    ["hcaptcha", "dark"],
    ["hcaptcha", "light"],
  ] as const)("%s recebe %s", async (provedor, tema) => {
    window.localStorage.setItem(STORAGE_KEY, tema);
    const { DesafioHumano } = await import("./DesafioHumano");
    render(<DesafioHumano provedor={provedor} chavePublica="chave" aoMudar={vi.fn()} />, { wrapper: await comTema() });
    await act(async () => {
      (janela[`aoCarregarCaptcha_${provedor}`] as () => void)();
    });
    expect(opcoes.theme).toBe(tema);
  });

  it("trocar o tema refaz o desafio e descarta o token do anterior", async () => {
    window.localStorage.setItem(STORAGE_KEY, "light");
    const { DesafioHumano } = await import("./DesafioHumano");
    const aoMudar = vi.fn();
    render(<DesafioHumano {...DESAFIO} aoMudar={aoMudar} />, { wrapper: await comTema() });
    await carregarScript();
    act(() => opcoes.callback!("tok"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Trocar tema" }));
    });
    expect(api.remove).toHaveBeenCalledWith("w1");
    expect(api.render).toHaveBeenCalledTimes(2);
    expect(opcoes.theme).toBe("dark");
    expect(aoMudar).toHaveBeenLastCalledWith(null);
  });
});

describe("na tela de login", () => {
  async function montar() {
    const { LoginForm } = await import("./LoginForm");
    const { signInWithPassword } = await import("@/app/actions/auth/signInWithPassword");
    render(<LoginForm />, { wrapper: await comTema() });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "pessoa@exemplo.com" } });
    fireEvent.change(screen.getByLabelText("Senha"), { target: { value: "SenhaQueServe#1" } });
    return vi.mocked(signInWithPassword);
  }
  const enviar = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    });

  it("não carrega nada do provedor enquanto o servidor não pede", async () => {
    const acao = await montar();
    acao.mockResolvedValue({ ok: false, error: "invalid_credentials" });
    await enviar();
    expect(script()).toBeNull();
    expect(screen.queryByTestId("desafio-humano")).toBeNull();
  });

  it("pede o desafio, segura o envio sem token e manda cada token uma vez só", async () => {
    const acao = await montar();
    acao.mockResolvedValue({ ok: false, error: "invalid_credentials", captcha: DESAFIO });
    await enviar();
    expect(screen.getByRole("alert").textContent).toBe("Email ou senha incorretos.");
    await carregarScript();

    await enviar();
    expect(acao).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("Confirme que você é uma pessoa para continuar.");

    act(() => opcoes.callback!("tok-1"));
    await enviar();
    expect(acao).toHaveBeenLastCalledWith(expect.anything(), undefined, "tok-1");
    expect(api.render).toHaveBeenCalledTimes(2);

    await enviar();
    expect(acao).toHaveBeenCalledTimes(2);
  });
});
