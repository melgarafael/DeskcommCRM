// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";

import { FaixaDeVersaoNova } from "./FaixaDeVersaoNova";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));

const FRASE =
  "Nova versão do sistema disponível. Recarregue a página quando terminar o que está fazendo.";
const consulta = vi.mocked(apiClient.get);
const atualizarSw = vi.fn();
const recarregar = vi.fn();

function noServidor(versao: string) {
  consulta.mockResolvedValue({ data: { version: versao } } as never);
}

function montar(versaoCarregada: string) {
  const cliente = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const arvore = (versao: string) => (
    <QueryClientProvider client={cliente}>
      <FaixaDeVersaoNova versaoCarregada={versao} />
    </QueryClientProvider>
  );
  const tela = render(arvore(versaoCarregada));
  return { ...tela, trocarProp: (versao: string) => tela.rerender(arvore(versao)) };
}

beforeEach(() => {
  consulta.mockReset();
  atualizarSw.mockReset().mockResolvedValue(undefined);
  recarregar.mockReset();
  window.sessionStorage.clear();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: async () => ({ update: atualizarSw }) },
  });
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, reload: recarregar },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("faixa de versão nova", () => {
  it("versão igual à carregada: nada na tela", async () => {
    noServidor("1.2.3");
    montar("1.2.3");
    await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status")).toBeNull();
    expect(atualizarSw).not.toHaveBeenCalled();
  });

  it("versão diferente: avisa, com a frase e o botão, e pede ao navegador o service worker novo", async () => {
    noServidor("1.2.4");
    montar("1.2.3");
    expect(await screen.findByRole("status")).toHaveTextContent(FRASE);
    const botao = screen.getByRole("button", { name: "Recarregar" });
    // Botão do projeto: alvo de 44 px no celular e anel de foco visível.
    expect(botao.className).toContain("min-h-11");
    expect(botao.className).toContain("lg:min-h-0");
    expect(botao.className).toContain("focus-visible:ring-2");
    await waitFor(() => expect(atualizarSw).toHaveBeenCalledTimes(1));
    expect(consulta).toHaveBeenCalledWith("/api/v1/system/versao-em-execucao");
  });

  it("volta de versão (rollback) também avisa", async () => {
    noServidor("1.2.2");
    montar("1.2.3");
    expect(await screen.findByRole("status")).toHaveTextContent(FRASE);
  });

  it("carregada fora de release: não consulta o servidor e não avisa", async () => {
    noServidor("1.2.3");
    montar("desconhecido");
    await act(async () => {});
    expect(consulta).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("servidor devolve versão fora de release: não avisa", async () => {
    noServidor("desconhecido");
    montar("1.2.3");
    await waitFor(() => expect(consulta).toHaveBeenCalled());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("erro na consulta (401, 5xx, rede): sem notícia, sem faixa e sem tentar de novo", async () => {
    // Timers falsos: o `retry` padrão do React Query esperaria 1 s, 2 s... antes
    // de repetir. Com `retry: false`, 5 s depois ainda há UMA consulta só.
    vi.useFakeTimers();
    consulta.mockRejectedValue(new Error("503"));
    montar("1.2.3");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(consulta).toHaveBeenCalledTimes(1);
  });

  it("ao voltar o foco da janela com a consulta já velha (mais de 60 s), consulta de novo", async () => {
    vi.useFakeTimers();
    noServidor("1.2.3");
    montar("1.2.3");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(consulta).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    // Ainda dentro do intervalo de 5 min: nada consultou por conta própria.
    expect(consulta).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(consulta).toHaveBeenCalledTimes(2);
  });

  it("a versão carregada trava na primeira renderização: a prop nova NÃO cancela o aviso", async () => {
    noServidor("1.2.4");
    const { trocarProp } = montar("1.2.3");
    expect(await screen.findByRole("status")).toBeInTheDocument();
    // O layout renderizou de novo já com a versão nova (router.refresh), mas
    // esta aba segue rodando o código antigo.
    trocarProp("1.2.4");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("NUNCA recarrega sozinha: só no clique do botão", async () => {
    noServidor("1.2.4");
    montar("1.2.3");
    await screen.findByRole("status");
    await act(async () => {});
    expect(recarregar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Recarregar" }));
    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it("fechar o aviso o esconde para aquela versão", async () => {
    noServidor("1.2.4");
    montar("1.2.3");
    await screen.findByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a dispensa vale só para a versão dispensada: outra versão nova reaparece", async () => {
    noServidor("1.2.4");
    montar("1.2.3");
    await screen.findByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso" }));
    expect(screen.queryByRole("status")).toBeNull();

    // O servidor passa para uma terceira versão; um erro de pedaço força a consulta.
    noServidor("1.2.5");
    const erro = new Error("Loading chunk 3 failed.");
    erro.name = "ChunkLoadError";
    const evento = new Event("unhandledrejection") as Event & { reason?: unknown };
    evento.reason = erro;
    act(() => {
      window.dispatchEvent(evento);
    });
    expect(await screen.findByRole("status")).toHaveTextContent(FRASE);
  });

  it("consulta que volta 401 (sessão expirada): sem faixa e sem erro solto", async () => {
    consulta.mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
    montar("1.2.3");
    await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(screen.queryByRole("status")).toBeNull();
    expect(atualizarSw).not.toHaveBeenCalled();
  });

  describe("erro de pedaço (ChunkLoadError)", () => {
    function chunkQueFalhou() {
      const erro = new Error("Loading chunk 7 failed.");
      erro.name = "ChunkLoadError";
      // `PromiseRejectionEvent` não existe no jsdom: o ouvinte só lê `reason`.
      const evento = new Event("unhandledrejection") as Event & { reason?: unknown };
      evento.reason = erro;
      act(() => {
        window.dispatchEvent(evento);
      });
    }

    it("força uma consulta, e várias em sequência viram UMA (espera de 30 s)", async () => {
      let agora = Date.parse("2026-12-18T12:00:00Z");
      vi.spyOn(Date, "now").mockImplementation(() => agora);
      noServidor("1.2.3");
      montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));

      chunkQueFalhou();
      chunkQueFalhou();
      chunkQueFalhou();
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(2));
      await act(async () => {});
      expect(consulta).toHaveBeenCalledTimes(2);

      agora += 31_000;
      chunkQueFalhou();
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(3));
    });

    it("o evento `error` (script que falhou ao carregar) também força a consulta", async () => {
      noServidor("1.2.3");
      montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
      const erro = new Error("Failed to load chunk /_next/static/chunks/a.js");
      act(() => {
        window.dispatchEvent(new ErrorEvent("error", { error: erro, message: erro.message }));
      });
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(2));
    });

    it("o evento `error` sem objeto de erro usa a mensagem", async () => {
      noServidor("1.2.3");
      montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
      act(() => {
        window.dispatchEvent(new ErrorEvent("error", { message: "Loading chunk 9 failed." }));
      });
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(2));
    });

    it("ao desmontar, tira os dois ouvintes (nada consulta depois)", async () => {
      const adicionados: string[] = [];
      const removidos: string[] = [];
      const adicionar = window.addEventListener.bind(window);
      const remover = window.removeEventListener.bind(window);
      vi.spyOn(window, "addEventListener").mockImplementation(((
        tipo: string,
        ...resto: never[]
      ) => {
        adicionados.push(tipo);
        return (adicionar as (t: string, ...r: never[]) => void)(tipo, ...resto);
      }) as never);
      vi.spyOn(window, "removeEventListener").mockImplementation(((
        tipo: string,
        ...resto: never[]
      ) => {
        removidos.push(tipo);
        return (remover as (t: string, ...r: never[]) => void)(tipo, ...resto);
      }) as never);
      noServidor("1.2.3");
      const { unmount } = montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
      expect(adicionados).toEqual(expect.arrayContaining(["unhandledrejection", "error"]));

      unmount();
      expect(removidos).toEqual(expect.arrayContaining(["unhandledrejection", "error"]));
      chunkQueFalhou();
      window.dispatchEvent(new ErrorEvent("error", { message: "Loading chunk 9 failed." }));
      await act(async () => {});
      expect(consulta).toHaveBeenCalledTimes(1);
    });

    it("não deixa de propagar o erro (sem preventDefault)", async () => {
      noServidor("1.2.3");
      montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
      const erro = new Error("x");
      erro.name = "ChunkLoadError";
      const evento = new Event("unhandledrejection", { cancelable: true }) as Event & {
        reason?: unknown;
      };
      evento.reason = erro;
      act(() => {
        window.dispatchEvent(evento);
      });
      expect(evento.defaultPrevented).toBe(false);
    });

    it("erro que não é de pedaço não consulta", async () => {
      noServidor("1.2.3");
      montar("1.2.3");
      await waitFor(() => expect(consulta).toHaveBeenCalledTimes(1));
      const evento = new Event("unhandledrejection") as Event & { reason?: unknown };
      evento.reason = new TypeError("x is not a function");
      act(() => {
        window.dispatchEvent(evento);
      });
      await act(async () => {});
      expect(consulta).toHaveBeenCalledTimes(1);
    });
  });
});
