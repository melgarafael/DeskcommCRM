/**
 * O RELÓGIO DA INBOX HIDRATA NO INSTANTE DO SERVIDOR E SÓ DEPOIS SEGUE O LOCAL (#6512).
 *
 * `useAgoraDaTela` substituiu o `useState(() => new Date())` + `setInterval` do
 * `InboxLayout`. Três promessas dele, cada uma presa aqui por comportamento:
 *  1. o primeiro render do cliente é o instante do servidor (senão: React #418);
 *  2. logo depois de montar, o relógio passa a ser o de quem está olhando;
 *  3. ele segue andando a cada 30 s — é o que faz a janela de 24h vencer
 *     sozinha com a aba aberta (antes vigiado por símbolo em
 *     `tests/unit/janela-de-atendimento.test.tsx`).
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAgoraDaTela } from "./useAgoraDaTela";

const SERVIDOR = "2026-12-17T15:00:00.000Z";
const NAVEGADOR = new Date("2026-12-19T15:00:00.000Z");

function Relogio({ inicial }: { inicial?: string | null }) {
  const agora = useAgoraDaTela(inicial);
  return <time>{agora.toISOString()}</time>;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useAgoraDaTela (#6512)", () => {
  it("hidrata com o instante do servidor, passa ao relógio local ao montar e anda a cada 30 s", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date(SERVIDOR));
    const html = renderToString(<Relogio inicial={SERVIDOR} />);

    vi.setSystemTime(NAVEGADOR);
    const erros: unknown[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    await act(async () => {
      hydrateRoot(container, <Relogio inicial={SERVIDOR} />, {
        onRecoverableError: (erro) => erros.push(erro),
      });
    });

    expect(erros, "o primeiro render do cliente divergiu do HTML do servidor").toEqual([]);
    expect(container.textContent, "depois de montar o relógio é o de quem olha").toBe(
      NAVEGADOR.toISOString(),
    );

    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(container.textContent, "o relógio parou: a janela não vence com a aba aberta").toBe(
      new Date(NAVEGADOR.getTime() + 30_000).toISOString(),
    );
  });
});
