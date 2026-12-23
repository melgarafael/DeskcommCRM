/**
 * Desmontar o widget do chat no site (`public/webchat.js`, issue #5543).
 *
 * Em site de página única o script monta a bolha e o iframe no `body` e não tinha caminho
 * de volta: ao navegar para uma área onde o chat não deve aparecer, a bolha ficava na tela,
 * os listeners de `message`, `resize` e de documento seguiam ativos e o `setTimeout` de
 * auto-abrir podia disparar numa tela onde o widget já tinha saído.
 *
 * O teste roda no jsdom, como os vizinhos (`webchat-bolha.test.ts`, `webchat-eventos.test.ts`):
 * o arquivo é JavaScript de navegador, sem módulo, carregado por `createRequire`.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat.js");
const requerer = createRequire(CAMINHO);
const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";
const ORIGEM_CRM = "https://crm.exemplo.com.br";

interface Ouvinte {
  alvo: EventTarget;
  tipo: string;
  funcao: unknown;
}

/** Superfície que o espião troca em `window` e `document` para contar o que o script registra. */
type AlternarOuvinte = (tipo: string, fn: unknown, opcoes?: unknown) => void;

describe("desmontar o widget do chat (#5543)", () => {
  /** Tudo o que a página (ou o script) registrou em `window` e `document` enquanto o espião estava de pé. */
  let adicionados: Ouvinte[] = [];
  let removidos: Ouvinte[] = [];
  let originais: Array<{ alvo: EventTarget; add: unknown; remove: unknown }> = [];
  let janelaAtual: { postMessage: ReturnType<typeof vi.fn> } | null = null;

  function comOuvintes(alvo: EventTarget): {
    addEventListener: AlternarOuvinte;
    removeEventListener: AlternarOuvinte;
  } {
    return alvo as unknown as {
      addEventListener: AlternarOuvinte;
      removeEventListener: AlternarOuvinte;
    };
  }

  function interceptarOuvintes(): void {
    for (const alvo of [window, document] as EventTarget[]) {
      const mutavel = comOuvintes(alvo);
      const add = mutavel.addEventListener;
      const remove = mutavel.removeEventListener;
      originais.push({ alvo, add, remove });
      mutavel.addEventListener = function (tipo, fn, opcoes) {
        if (fn) adicionados.push({ alvo, tipo, funcao: fn });
        add.call(mutavel, tipo, fn, opcoes);
      };
      mutavel.removeEventListener = function (tipo, fn, opcoes) {
        removidos.push({ alvo, tipo, funcao: fn });
        remove.call(mutavel, tipo, fn, opcoes);
      };
    }
  }

  function restaurarOuvintes(): void {
    for (const { alvo, add, remove } of originais) {
      const mutavel = comOuvintes(alvo);
      mutavel.addEventListener = add as AlternarOuvinte;
      mutavel.removeEventListener = remove as AlternarOuvinte;
    }
    originais = [];
  }

  /** Ouvintes registrados desde `marca` que ainda não foram removidos com o MESMO par (alvo, tipo, função). */
  function vivosDesde(marca: number): Ouvinte[] {
    return adicionados
      .slice(marca)
      .filter(
        (a) =>
          !removidos.some(
            (r) => r.alvo === a.alvo && r.tipo === a.tipo && r.funcao === a.funcao,
          ),
      );
  }

  beforeEach(() => {
    adicionados = [];
    removidos = [];
    originais = [];
    janelaAtual = null;
    interceptarOuvintes();
  });

  afterEach(() => {
    restaurarOuvintes();
    document.querySelectorAll("script[src], iframe, button, div").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchat;
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete requerer.cache[requerer.resolve(CAMINHO)];
    vi.useRealTimers();
  });

  /** Roda o script como o site faria: um `<script src>` no `<head>`; devolve quantos ouvintes nasceram. */
  function rodarScript(formato = "bolha", alvo?: string): number {
    const marca = adicionados.length;
    const script = document.createElement("script");
    script.src = `${SRC_CRM}?k=wck_abc&f=${formato}`;
    if (alvo) script.setAttribute("data-webchat-alvo", alvo);
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
    return marca;
  }

  function montar(formato = "bolha"): {
    bolha: HTMLButtonElement;
    iframe: HTMLIFrameElement;
    janela: { postMessage: ReturnType<typeof vi.fn> };
    marca: number;
  } {
    const marca = rodarScript(formato);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const bolha = document.querySelector("button") as HTMLButtonElement;
    // O jsdom não tem `contentWindow`: é ele que amarra o `postMessage` ao iframe desta bolha.
    const janela = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: janela, configurable: true });
    janelaAtual = janela;
    return { bolha, iframe, janela, marca };
  }

  function remover(): void {
    (window as unknown as { __webchat: { remover: () => void } }).__webchat.remover();
  }

  function dispararMensagem(data: unknown, origin: string, source?: unknown): void {
    const evento = new Event("message");
    Object.defineProperty(evento, "data", { value: data });
    Object.defineProperty(evento, "origin", { value: origin });
    Object.defineProperty(evento, "source", { value: source === undefined ? janelaAtual : source });
    window.dispatchEvent(evento);
  }

  // ---------- (1) API pública e atributos fixos ----------

  it("expõe window.__webchat.remover só depois de montar, com os atributos data-webchat nos elementos", () => {
    // Antes de montar: nada de API pendurada na janela do cliente.
    expect((window as unknown as Record<string, unknown>).__webchat).toBeUndefined();

    const { bolha, iframe } = montar();

    expect(typeof (window as unknown as { __webchat: { remover: unknown } }).__webchat.remover).toBe(
      "function",
    );
    expect(iframe.getAttribute("data-webchat")).toBe("iframe");
    expect(bolha.getAttribute("data-webchat")).toBe("bolha");
    // Acessibilidade continua onde estava: título do iframe e rótulo da bolha.
    expect(iframe.title).toBe("Chat de atendimento");
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat");
  });

  it("no formato embutido o iframe também ganha data-webchat=\"iframe\" e não há bolha no DOM", () => {
    const alvo = document.createElement("div");
    alvo.id = "webchat-aqui";
    document.body.appendChild(alvo);
    try {
      rodarScript("embutido", "#webchat-aqui");

      const iframe = document.querySelector("iframe") as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
      expect(iframe.getAttribute("data-webchat")).toBe("iframe");
      expect(document.querySelector("button")).toBeNull();
      expect(alvo.contains(iframe)).toBe(true);
    } finally {
      alvo.remove();
    }
  });

  // ---------- (2a) montar, remover, e o DOM volta ao estado inicial ----------

  it("remover tira o iframe e a bolha do DOM e zera __webchatMontado", () => {
    const { bolha, iframe, marca } = montar();
    expect(document.body.contains(iframe)).toBe(true);
    expect(document.body.contains(bolha)).toBe(true);
    expect((window as unknown as Record<string, unknown>).__webchatMontado).toBe(true);

    remover();

    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect((window as unknown as Record<string, unknown>).__webchatMontado).toBe(false);
    // e os ouvintes que esta montagem instalou não ficaram pendurados
    expect(vivosDesde(marca)).toHaveLength(0);
  });

  // ---------- (2b) os listeners vão embora com a remoção ----------

  it("depois de remover, postMessage da origem do CRM não chega a nenhum handler", () => {
    const { janela, marca } = montar();

    // Controle: com o widget montado, `pronto` faz o script responder com o contexto.
    dispararMensagem({ tipo: "pronto" }, ORIGEM_CRM);
    expect(janela.postMessage).toHaveBeenCalledTimes(1);
    const ouvintesDaMontagem = vivosDesde(marca);
    expect(ouvintesDaMontagem.length).toBeGreaterThan(0);

    remover();

    // A mensagem da origem do CRM passa em branco: nenhum handler sobreviveu (prova por efeito).
    dispararMensagem({ tipo: "pronto" }, ORIGEM_CRM);
    dispararMensagem({ tipo: "nao-lidas", n: 3 }, ORIGEM_CRM);
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: true }, ORIGEM_CRM);
    expect(janela.postMessage).toHaveBeenCalledTimes(1);

    // E os mesmos pares (alvo, tipo, função) que a montagem registrou foram removidos um a um.
    expect(vivosDesde(marca)).toHaveLength(0);
    for (const ouvinte of ouvintesDaMontagem) {
      expect(
        removidos.some(
          (r) => r.alvo === ouvinte.alvo && r.tipo === ouvinte.tipo && r.funcao === ouvinte.funcao,
        ),
      ).toBe(true);
    }
  });

  it("depois de remover, Esc e resize não mexem mais no widget que saiu", () => {
    vi.useFakeTimers();
    const { bolha, iframe } = montar();
    // Abre o painel e captura o tamanho de desktop antes da remoção.
    fireEvent.click(bolha);
    expect(iframe.style.display).toBe("block");
    expect(iframe.style.height).toBe("600px");

    remover();

    // Se o listener de documento (Esc) tivesse sobrevivido, o iframe seria fechado.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(iframe.style.display).toBe("block");

    // Se o listener de `resize` tivesse sobrevivido, a tela estreita viraria altura 100%.
    const larguraOriginal = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 320, configurable: true });
    try {
      window.dispatchEvent(new Event("resize"));
      expect(iframe.style.height).toBe("600px");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: larguraOriginal, configurable: true });
    }

    // Nenhum handler de evento pendurado e nenhum timer NOVO pendurado.
    //
    // O `getTimerCount()` ABSOLUTO não serve de asserção: ao montar o iframe o jsdom agenda
    // tarefa própria (carregamento do quadro), e ela cai no relógio falso quando o runner está
    // carregado — foi assim que o `verify-parte (5)` do #5553 viu 1 onde a máquina local via 0,
    // com o arquivo verde rodando sozinho. A prova aqui é por EFEITO: a mensagem que agendaria
    // o auto-abrir passa em branco, então o relógio não ganha timer nenhum. Quem prova que o
    // timer do widget é cancelado é o caso seguinte (`remover cancela o auto-abrir agendado`),
    // que o vê nascer (+1 sobre a base) e sumir (volta à base).
    const pendentesAntes = vi.getTimerCount();
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: true }, ORIGEM_CRM);
    expect(vi.getTimerCount()).toBe(pendentesAntes);
  });

  it("remover cancela o auto-abrir agendado", () => {
    vi.useFakeTimers();
    const { iframe } = montar();
    // Pela DIFERENÇA, como o caso anterior: a tarefa de carregamento do iframe do jsdom pode
    // estar no relógio falso quando o runner está carregado (ver o comentário acima).
    const base = vi.getTimerCount();
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    expect(vi.getTimerCount()).toBe(base + 1);

    remover();

    expect(vi.getTimerCount()).toBe(base);
    vi.advanceTimersByTime(60000);
    // O timer não sobrou para abrir a janela numa tela onde o widget já saiu.
    expect(iframe.style.display).toBe("none");
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  // ---------- (2c) montar de novo depois de remover ----------

  it("montar de novo depois de remover volta a funcionar, sem duplicar iframe nem bolha", () => {
    const primeiro = montar();
    remover();
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(document.querySelectorAll("button")).toHaveLength(0);

    const marca = rodarScript();
    const iframes = document.querySelectorAll("iframe");
    const bolhas = document.querySelectorAll("button");
    expect(iframes).toHaveLength(1);
    expect(bolhas).toHaveLength(1);
    expect((window as unknown as Record<string, unknown>).__webchatMontado).toBe(true);
    expect(primeiro.iframe.isConnected).toBe(false);

    const novaBolha = bolhas[0] as HTMLButtonElement;
    const novoIframe = iframes[0] as HTMLIFrameElement;
    expect(novoIframe.getAttribute("data-webchat")).toBe("iframe");
    expect(novaBolha.getAttribute("data-webchat")).toBe("bolha");

    // A bolha nova responde: o widget voltou de verdade, não é só um nó no DOM.
    fireEvent.click(novaBolha);
    expect(novoIframe.style.display).toBe("block");
    expect(novaBolha.getAttribute("aria-expanded")).toBe("true");

    // E o remover exposto agora desmonta a montagem nova.
    remover();
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect(vivosDesde(marca)).toHaveLength(0);
  });

  // ---------- (2d) idempotência ----------

  it("remover duas vezes seguidas não lança e não deixa referência torta", () => {
    const { bolha, iframe } = montar();

    expect(() => {
      remover();
      remover();
    }).not.toThrow();

    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(document.querySelectorAll("button")).toHaveLength(0);
    expect(iframe.isConnected).toBe(false);
    expect(bolha.isConnected).toBe(false);
    expect((window as unknown as Record<string, unknown>).__webchatMontado).toBe(false);

    // A terceira chamada, já sem instância, também não lança e não ressuscita nada.
    expect(() => remover()).not.toThrow();
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });
});
