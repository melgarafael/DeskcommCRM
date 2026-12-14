/**
 * Script da bolha do chat no site (`public/webchat.js`, spec 36, F2, Task 4).
 *
 * O arquivo é JavaScript de navegador, sem módulo. Carregado aqui com `createRequire`,
 * ele expõe as funções puras por `module.exports`. O teste de DOM roda no jsdom, que já é
 * o ambiente padrão deste repositório (`vitest.config.ts`).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface ModuloDaBolha {
  origemDoScript: (src: string) => string | null;
  chaveDoScript: (src: string) => string | null;
  montarContexto: (
    loc: { href: string },
    doc: { referrer: string },
  ) => { href: string; referrer: string; utm: Record<string, string> };
  aceitarMensagem: (
    evento: { origin: string; source: unknown },
    origemDoCrm: string,
    iframe: { contentWindow: unknown },
  ) => boolean;
  formatoDoScript: (src: string) => string | null;
  posicaoDoScript: (src: string) => string | null;
  alvoDoScript: (src: string) => string | null;
  /** Fazenda pura: devolve { autoAbrirSegundos, som } quando o dado é um `ajustes` válido. */
  ajustesDaMensagem: (dado: unknown) => { autoAbrirSegundos: number; som: boolean } | null;
  /** Função pura: a aparência lida da resposta da rota da bolha, ou null quando não há nada a aplicar. */
  aparenciaDaResposta: (
    corpo: unknown,
  ) => {
    texto: string | null;
    imagem: string | null;
    cor: string | null;
    corTexto: string | null;
    janelaComTema: boolean;
  } | null;
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat.js");
const requerer = createRequire(CAMINHO);

function carregarModulo(): ModuloDaBolha {
  return requerer(CAMINHO) as ModuloDaBolha;
}

const modulo = carregarModulo();

describe("montarContexto", () => {
  it("devolve só href, referrer e os utm_*, sem fragmento nem outros parâmetros", () => {
    const contexto = modulo.montarContexto(
      { href: "https://loja.exemplo.com.br/produto?token=x&utm_source=g&q=1#secao" },
      { referrer: "https://busca.exemplo.com.br/" },
    );

    expect(contexto.utm).toEqual({ utm_source: "g" });
    expect(contexto.referrer).toBe("https://busca.exemplo.com.br/");
    expect(contexto.href).toBe("https://loja.exemplo.com.br/produto?utm_source=g");
    expect(contexto.href).not.toContain("#");
    expect(contexto.href).not.toContain("token");
    expect(contexto.href).not.toContain("q=1");
  });

  it("guarda as cinco chaves utm_* e ignora outros nomes", () => {
    const contexto = modulo.montarContexto(
      {
        href: "https://loja.exemplo.com.br/?utm_source=a&utm_medium=b&utm_campaign=c&utm_term=d&utm_content=e&utm_id=f",
      },
      { referrer: "" },
    );

    expect(contexto.utm).toEqual({
      utm_source: "a",
      utm_medium: "b",
      utm_campaign: "c",
      utm_term: "d",
      utm_content: "e",
    });
  });

  it("apara o valor e corta utm acima de 200 caracteres", () => {
    const longo = "a".repeat(250);
    const contexto = modulo.montarContexto(
      { href: `https://loja.exemplo.com.br/?utm_source=${longo}&utm_medium=%20%20%20` },
      { referrer: "" },
    );

    expect(contexto.utm.utm_source).toHaveLength(200);
    expect(contexto.utm.utm_source).toBe("a".repeat(200));
    expect(contexto.utm).not.toHaveProperty("utm_medium");
  });

  it("reduz o referrer a origem e caminho, sem query nem fragmento", () => {
    const contexto = modulo.montarContexto(
      { href: "https://loja.exemplo.com.br/" },
      { referrer: "https://busca.exemplo.com.br/resultado?token=abc#x" },
    );

    expect(contexto.referrer).toBe("https://busca.exemplo.com.br/resultado");
    expect(contexto.referrer).not.toContain("token");
    expect(contexto.referrer).not.toContain("#");
  });

  it("referrer inválido ou que não é http(s) vira vazio", () => {
    const ruim = (ref: string) =>
      modulo.montarContexto({ href: "https://loja.exemplo.com.br/" }, { referrer: ref }).referrer;

    expect(ruim("nao e url")).toBe("");
    expect(ruim("javascript:alert(1)")).toBe("");
  });

  it("referrer vazio continua vazio", () => {
    expect(
      modulo.montarContexto({ href: "https://loja.exemplo.com.br/" }, { referrer: "" }).referrer,
    ).toBe("");
  });

  it("corta o referrer reduzido em 200 caracteres", () => {
    const caminho = "a".repeat(300);
    const contexto = modulo.montarContexto(
      { href: "https://loja.exemplo.com.br/" },
      { referrer: `https://busca.exemplo.com.br/${caminho}?q=1` },
    );

    expect(contexto.referrer).toHaveLength(200);
    expect(contexto.referrer.startsWith("https://busca.exemplo.com.br/")).toBe(true);
  });

  it("sem parâmetro algum devolve utm vazio e href sem query", () => {
    const contexto = modulo.montarContexto(
      { href: "https://loja.exemplo.com.br/contato" },
      { referrer: "" },
    );

    expect(contexto).toEqual({
      href: "https://loja.exemplo.com.br/contato",
      referrer: "",
      utm: {},
    });
  });
});

describe("aceitarMensagem", () => {
  const iframe = { contentWindow: { janela: "do chat" } };
  const origemDoCrm = "https://crm.exemplo.com.br";

  it("é verdadeiro só com origin e source certos", () => {
    expect(
      modulo.aceitarMensagem(
        { origin: origemDoCrm, source: iframe.contentWindow },
        origemDoCrm,
        iframe,
      ),
    ).toBe(true);
  });

  it("é falso com origin diferente", () => {
    expect(
      modulo.aceitarMensagem(
        { origin: "https://outro.exemplo.com.br", source: iframe.contentWindow },
        origemDoCrm,
        iframe,
      ),
    ).toBe(false);
  });

  it("é falso com source diferente", () => {
    expect(
      modulo.aceitarMensagem(
        { origin: origemDoCrm, source: { janela: "outra" } },
        origemDoCrm,
        iframe,
      ),
    ).toBe(false);
  });

  it('é falso com origem "null"', () => {
    const semOrigem = { contentWindow: null };
    expect(modulo.aceitarMensagem({ origin: "null", source: null }, "null", semOrigem)).toBe(false);
    expect(modulo.aceitarMensagem({ origin: "null", source: null }, origemDoCrm, semOrigem)).toBe(
      false,
    );
  });

  it("é falso quando o iframe ainda não tem janela", () => {
    expect(
      modulo.aceitarMensagem({ origin: origemDoCrm, source: null }, origemDoCrm, {
        contentWindow: null,
      }),
    ).toBe(false);
  });
});

describe("chaveDoScript", () => {
  it("aceita a chave no formato wck_", () => {
    expect(modulo.chaveDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc-_1")).toBe(
      "wck_abc-_1",
    );
  });

  it.each([
    ["sem ?k=", "https://crm.exemplo.com.br/webchat.js"],
    ["k vazio", "https://crm.exemplo.com.br/webchat.js?k="],
    ["sem prefixo wck_", "https://crm.exemplo.com.br/webchat.js?k=abc"],
    ["só o prefixo", "https://crm.exemplo.com.br/webchat.js?k=wck_"],
    ["com espaço", "https://crm.exemplo.com.br/webchat.js?k=wck_a%20b"],
    ["com barra", "https://crm.exemplo.com.br/webchat.js?k=wck_a%2Fb"],
    ["longa demais", `https://crm.exemplo.com.br/webchat.js?k=wck_${"a".repeat(65)}`],
  ])("rejeita a chave (%s)", (_nome, src) => {
    expect(modulo.chaveDoScript(src)).toBeNull();
  });
});

describe("origemDoScript", () => {
  it("devolve a origem do src e ignora os parâmetros", () => {
    expect(
      modulo.origemDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&token=x"),
    ).toBe("https://crm.exemplo.com.br");
  });

  it("mantém a porta do loopback em http", () => {
    expect(modulo.origemDoScript("http://localhost:3000/webchat.js?k=wck_abc")).toBe(
      "http://localhost:3000",
    );
  });

  it("recusa http fora do loopback e src inválido", () => {
    expect(modulo.origemDoScript("http://crm.exemplo.com.br/webchat.js?k=wck_abc")).toBeNull();
    expect(modulo.origemDoScript("nao-e-url")).toBeNull();
  });
});

describe("formato e posição - funções puras", () => {
  it("formatoDoScript aceita só os quatro formatos da lista fixa", () => {
    expect(modulo.formatoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=bolha")).toBe("bolha");
    expect(modulo.formatoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=painel")).toBe("painel");
    expect(modulo.formatoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=embutido")).toBe("embutido");
    expect(modulo.formatoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=pagina")).toBe("pagina");
  });

  it.each([
    ["f ausente", "https://crm.exemplo.com.br/webchat.js?k=wck_abc"],
    ["f fora da lista", "https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=qualquer_coisa"],
    ["f vazio", "https://crm.exemplo.com.br/webchat.js?k=wck_abc&f="],
  ])("formatoDoScript devolve null para %s", (_nome, src) => {
    expect(modulo.formatoDoScript(src)).toBeNull();
  });

  it("posicaoDoScript aceita direita e esquerda", () => {
    expect(modulo.posicaoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&p=direita")).toBe("direita");
    expect(modulo.posicaoDoScript("https://crm.exemplo.com.br/webchat.js?k=wck_abc&p=esquerda")).toBe("esquerda");
  });

  it.each([
    ["p ausente", "https://crm.exemplo.com.br/webchat.js?k=wck_abc"],
    ["p fora da lista", "https://crm.exemplo.com.br/webchat.js?k=wck_abc&p=centro"],
    ["p vazio", "https://crm.exemplo.com.br/webchat.js?k=wck_abc&p="],
  ])("posicaoDoScript devolve null para %s", (_nome, src) => {
    expect(modulo.posicaoDoScript(src)).toBeNull();
  });

  it("alvoDoScript lê o data-webchat-alvo do script", () => {
    const script = document.createElement("script");
    script.src = "https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=embutido";
    script.setAttribute("data-webchat-alvo", "#webchat-aqui");
    document.head.appendChild(script);
    try {
      expect(modulo.alvoDoScript(script.src)).toBe("#webchat-aqui");
    } finally {
      script.remove();
    }
  });

  it("alvoDoScript devolve null sem data-webchat-alvo", () => {
    const script = document.createElement("script");
    script.src = "https://crm.exemplo.com.br/webchat.js?k=wck_abc&f=embutido";
    document.head.appendChild(script);
    try {
      expect(modulo.alvoDoScript(script.src)).toBeNull();
    } finally {
      script.remove();
    }
  });
});

describe("montagem no DOM", () => {
  const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";

  afterEach(() => {
    document.querySelectorAll("script[src], iframe, button").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete requerer.cache[requerer.resolve(CAMINHO)];
  });

  function montarComSrc(src: string): void {
    const script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
  }

  it("chave ausente no ?k= não cria nada", () => {
    montarComSrc(SRC_CRM);

    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("button")).toBeNull();
  });

  it("chave fora do formato não cria nada", () => {
    montarComSrc(`${SRC_CRM}?k=wck_a/b`);

    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("button")).toBeNull();
  });

  it("chave válida cria a bolha e o iframe com os atributos fixos", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc`);

    const iframe = document.querySelector("iframe");
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute("src")).toBe("https://crm.exemplo.com.br/chat/wck_abc");
    expect(iframe?.getAttribute("title")).toBeTruthy();
    expect(iframe?.getAttribute("allow")).toBe("");
    expect(iframe?.getAttribute("loading")).toBe("lazy");
    expect(iframe?.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(iframe?.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox",
    );

    const bolha = document.querySelector("button");
    expect(bolha?.getAttribute("aria-label")).toBe("Abrir chat");
  });

  function montarNoDom(): {
    bolha: HTMLButtonElement;
    iframe: HTMLIFrameElement;
    janela: { postMessage: ReturnType<typeof vi.fn> };
  } {
    montarComSrc(`${SRC_CRM}?k=wck_abc`);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const bolha = document.querySelector("button") as HTMLButtonElement;
    // jsdom não garante janela real no iframe: a janela de teste é um espião.
    const janela = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: janela, configurable: true });
    return { bolha, iframe, janela };
  }

  function dispararMensagem(data: unknown, origin: string, source: unknown): void {
    const evento = new Event("message");
    Object.defineProperty(evento, "data", { value: data });
    Object.defineProperty(evento, "origin", { value: origin });
    Object.defineProperty(evento, "source", { value: source });
    window.dispatchEvent(evento);
  }

  const ORIGEM_CRM = "https://crm.exemplo.com.br";

  it("mensagem com origin forjada é ignorada, mesmo com a janela certa", () => {
    const { bolha, iframe, janela } = montarNoDom();
    fireEvent.click(bolha);

    dispararMensagem({ tipo: "fechar" }, "https://atacante.exemplo.com", janela);

    expect(iframe.style.display).toBe("block");
  });

  it("mensagem com source forjada é ignorada, mesmo com a origem certa", () => {
    const { bolha, iframe } = montarNoDom();
    fireEvent.click(bolha);

    dispararMensagem({ tipo: "fechar" }, ORIGEM_CRM, {});

    expect(iframe.style.display).toBe("block");
  });

  it("nao-lidas com origem ou source forjadas não mexe no badge", () => {
    const { bolha, janela } = montarNoDom();
    const badge = bolha.querySelector("span") as HTMLSpanElement;

    dispararMensagem({ tipo: "nao-lidas", n: 7 }, "https://atacante.exemplo.com", janela);
    dispararMensagem({ tipo: "nao-lidas", n: 7 }, ORIGEM_CRM, {});

    expect(badge.style.display).toBe("none");
    expect(badge.textContent).toBe("0");
  });

  it("nao-lidas com n inteiro de 0 a 99 atualiza o badge", () => {
    const { bolha, janela } = montarNoDom();
    const badge = bolha.querySelector("span") as HTMLSpanElement;

    dispararMensagem({ tipo: "nao-lidas", n: 5 }, ORIGEM_CRM, janela);
    expect(badge.textContent).toBe("5");
    expect(badge.style.display).toBe("block");

    dispararMensagem({ tipo: "nao-lidas", n: 99 }, ORIGEM_CRM, janela);
    expect(badge.textContent).toBe("99");

    dispararMensagem({ tipo: "nao-lidas", n: 0 }, ORIGEM_CRM, janela);
    expect(badge.style.display).toBe("none");
  });

  it.each([
    ["fracionário", 1.5],
    ["negativo", -1],
    ["100", 100],
    ["string", "5"],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("nao-lidas com n inválido (%s) é ignorado", (_nome, n) => {
    const { bolha, janela } = montarNoDom();
    const badge = bolha.querySelector("span") as HTMLSpanElement;

    dispararMensagem({ tipo: "nao-lidas", n }, ORIGEM_CRM, janela);

    expect(badge.style.display).toBe("none");
    expect(badge.textContent).toBe("0");
  });

  it("fechar válido fecha o painel e devolve aria-expanded", () => {
    const { bolha, iframe, janela } = montarNoDom();
    fireEvent.click(bolha);
    expect(bolha.getAttribute("aria-expanded")).toBe("true");

    dispararMensagem({ tipo: "fechar" }, ORIGEM_CRM, janela);

    expect(iframe.style.display).toBe("none");
    expect(bolha.getAttribute("aria-expanded")).toBe("false");
  });

  it("pronto responde com o contexto e o targetOrigin é a origem do CRM, nunca '*'", () => {
    const { iframe, janela } = montarNoDom();

    dispararMensagem({ tipo: "pronto" }, ORIGEM_CRM, janela);
    expect(janela.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ tipo: "contexto" }),
      ORIGEM_CRM,
    );

    iframe.dispatchEvent(new Event("load"));
    expect(janela.postMessage.mock.calls.length).toBe(2);
    for (const chamada of janela.postMessage.mock.calls) {
      expect(chamada[1]).toBe(ORIGEM_CRM);
      expect(chamada[1]).not.toBe("*");
    }
  });

  it("clique alterna aria-expanded, visibilidade e o rótulo", () => {
    const { bolha, iframe } = montarNoDom();

    fireEvent.click(bolha);
    expect(iframe.style.display).toBe("block");
    expect(bolha.getAttribute("aria-expanded")).toBe("true");
    expect(bolha.getAttribute("aria-label")).toBe("Fechar chat");

    fireEvent.click(bolha);
    expect(iframe.style.display).toBe("none");
    expect(bolha.getAttribute("aria-expanded")).toBe("false");
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat");
  });

  it("Esc fecha o painel aberto", () => {
    const { bolha, iframe } = montarNoDom();
    fireEvent.click(bolha);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(iframe.style.display).toBe("none");
  });

  it("segunda execução do script não cria um segundo botão", () => {
    montarNoDom();
    // Sem apagar `__webchatMontado`: é a segunda carga do mesmo script.
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);

    expect(document.querySelectorAll("button").length).toBe(1);
    expect(document.querySelectorAll("iframe").length).toBe(1);
  });

  it("espera o DOMContentLoaded quando o corpo ainda não existe", () => {
    const corpo = document.body;
    Object.defineProperty(document, "readyState", { configurable: true, get: () => "loading" });
    corpo.remove();
    try {
      montarComSrc(`${SRC_CRM}?k=wck_abc`);
      expect(document.querySelector("iframe")).toBeNull();
    } finally {
      document.documentElement.appendChild(corpo);
      delete (document as unknown as Record<string, unknown>).readyState;
    }

    document.dispatchEvent(new Event("DOMContentLoaded"));

    expect(document.querySelector("iframe")).not.toBeNull();
  });

  it("o arquivo não contém eval(, new Function, innerHTML, console.log, document.cookie", () => {
    const texto = readFileSync(CAMINHO, "utf8");
    for (const proibido of [
      "eval(",
      "new Function",
      "innerHTML",
      "console.log",
      "document.cookie",
      "XMLHttpRequest",
      "sendBeacon",
    ]) {
      expect(texto).not.toContain(proibido);
    }
  });

  // Esta cerca proibia qualquer `fetch(`. Passou a aceitar UM, o da aparência da bolha: o código
  // colado no site só leva a chave, e é por esse pedido que a bolha conhece a frase, a imagem e a
  // cor sem ninguém trocar o código. O que segue travado: é um só, vai à rota da bolha na origem
  // do CRM, sem credencial, sem referrer, sem cabeçalho e sem corpo.
  it("o arquivo faz uma única requisição, a da aparência da bolha, sem credencial e sem corpo", () => {
    const texto = readFileSync(CAMINHO, "utf8");
    expect(texto.split("fetch(").length - 1).toBe(1);
    const chamada = /window\.fetch\(([\s\S]*?)\}\);/.exec(texto)?.[1] ?? "";
    expect(chamada).toContain("origem + ROTA_DA_BOLHA + chave");
    expect(chamada).toContain('method: "GET"');
    expect(chamada).toContain('credentials: "omit"');
    expect(chamada).toContain('referrerPolicy: "no-referrer"');
    expect(chamada).not.toContain("body");
    expect(chamada).not.toContain("headers");
  });
});

describe("formato e posição - montagem no DOM", () => {
  const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";

  afterEach(() => {
    document.querySelectorAll("script[src], iframe, button, div").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete requerer.cache[requerer.resolve(CAMINHO)];
  });

  function montarComSrc(src: string): void {
    const script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
  }

  function montarComSrcEAttr(src: string, attrNome: string, attrValor: string): void {
    const script = document.createElement("script");
    script.src = src;
    script.setAttribute(attrNome, attrValor);
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
  }

  it("bolha padrão fica à direita (right: 20px)", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc`);
    const bolha = document.querySelector("button") as HTMLButtonElement;
    expect(bolha).not.toBeNull();
    expect(bolha.style.right).toBe("20px");
    expect(bolha.style.left).toBe("");
  });

  it("posicao esquerda coloca a bolha à esquerda (left: 20px)", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&p=esquerda`);
    const bolha = document.querySelector("button") as HTMLButtonElement;
    expect(bolha).not.toBeNull();
    expect(bolha.style.left).toBe("20px");
    expect(bolha.style.right).toBe("");
  });

  it("posicao esquerda abre o cartão do chat à esquerda, e a direita o abre à direita", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&p=esquerda`);
    fireEvent.click(document.querySelector("button") as HTMLButtonElement);
    const cartao = document.querySelector("iframe") as HTMLIFrameElement;
    expect(cartao.style.left).toBe("20px");
    expect(cartao.style.right).toBe("auto");
  });

  it("sem posicao o cartão do chat abre à direita", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc`);
    fireEvent.click(document.querySelector("button") as HTMLButtonElement);
    const cartao = document.querySelector("iframe") as HTMLIFrameElement;
    expect(cartao.style.right).toBe("20px");
    expect(cartao.style.left).toBe("auto");
  });

  it("valor de p fora da lista cai no padrão direita", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&p=centro`);
    const bolha = document.querySelector("button") as HTMLButtonElement;
    expect(bolha.style.right).toBe("20px");
    expect(bolha.style.left).toBe("");
  });

  it("valor de f fora da lista cai no padrão bolha (cria bolha e iframe)", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&f=qualquer_coisa`);
    expect(document.querySelector("button")).not.toBeNull();
    expect(document.querySelector("iframe")).not.toBeNull();
  });

  it("painel aberto ocupa a altura da tela e 380px colado na lateral direita", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&f=painel`);
    const bolha = document.querySelector("button") as HTMLButtonElement;
    fireEvent.click(bolha);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe.style.height).toBe("100vh");
    expect(iframe.style.width).toBe("380px");
    expect(iframe.style.right).toBe("0px");
    expect(iframe.style.left).toBe("auto");
    expect(iframe.style.top).toBe("0px");
    expect(iframe.style.bottom).toBe("0px");
  });

  it("painel aberto com posicao esquerda fica colado na lateral esquerda", () => {
    montarComSrc(`${SRC_CRM}?k=wck_abc&f=painel&p=esquerda`);
    const bolha = document.querySelector("button") as HTMLButtonElement;
    fireEvent.click(bolha);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe.style.left).toBe("0px");
    expect(iframe.style.right).toBe("auto");
    expect(iframe.style.height).toBe("100vh");
    expect(iframe.style.width).toBe("380px");
  });

  it("embutido sem alvo não cria nada e não lança", () => {
    expect(() => montarComSrc(`${SRC_CRM}?k=wck_abc&f=embutido`)).not.toThrow();
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("button")).toBeNull();
  });

  it("embutido com seletor inválido não lança e não cria nada", () => {
    expect(() =>
      montarComSrcEAttr(`${SRC_CRM}?k=wck_abc&f=embutido`, "data-webchat-alvo", "[["),
    ).not.toThrow();
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector("button")).toBeNull();
  });

  it("embutido com alvo cria o iframe dentro do elemento alvo e sem bolha", () => {
    const alvo = document.createElement("div");
    alvo.id = "webchat-aqui";
    document.body.appendChild(alvo);
    try {
      montarComSrcEAttr(`${SRC_CRM}?k=wck_abc&f=embutido`, "data-webchat-alvo", "#webchat-aqui");
      const iframe = document.querySelector("iframe") as HTMLIFrameElement;
      expect(iframe).not.toBeNull();
      expect(alvo.contains(iframe)).toBe(true);
      expect(document.querySelector("button")).toBeNull();
    } finally {
      alvo.remove();
    }
  });

  it("pagina chama window.open com noopener,noreferrer e não abre o painel", () => {
    const openSpy = vi.spyOn(window, "open");
    try {
      montarComSrc(`${SRC_CRM}?k=wck_abc&f=pagina`);
      const bolha = document.querySelector("button") as HTMLButtonElement;
      fireEvent.click(bolha);
      expect(openSpy).toHaveBeenCalledWith(
        "https://crm.exemplo.com.br/chat/wck_abc",
        "_blank",
        "noopener,noreferrer",
      );
      // não abre o painel: o iframe continua escondido
      const iframe = document.querySelector("iframe");
      expect(iframe?.style.display).toBe("none");
    } finally {
      openSpy.mockRestore();
    }
  });
});

/** --- Tarefa 10b: ajustes, auto-abrir, badge e som --- */

describe("ajustesDaMensagem (Tarefa 10b)", () => {
  it("devolve { autoAbrirSegundos, som } quando o dado é um ajustes válido", () => {
    expect(modulo.ajustesDaMensagem({ tipo: "ajustes", autoAbrirSegundos: 30, som: true })).toEqual(
      { autoAbrirSegundos: 30, som: true },
    );
  });

  it("aceita autoAbrirSegundos 0 e 120", () => {
    expect(modulo.ajustesDaMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: false })).toEqual(
      { autoAbrirSegundos: 0, som: false },
    );
    expect(modulo.ajustesDaMensagem({ tipo: "ajustes", autoAbrirSegundos: 120, som: true })).toEqual(
      { autoAbrirSegundos: 120, som: true },
    );
  });

  it.each([
    ["autoAbrir 121", { tipo: "ajustes", autoAbrirSegundos: 121, som: false }],
    ["autoAbrir -1", { tipo: "ajustes", autoAbrirSegundos: -1, som: false }],
    ["autoAbrir 1.5", { tipo: "ajustes", autoAbrirSegundos: 1.5, som: false }],
    ["autoAbrir texto", { tipo: "ajustes", autoAbrirSegundos: "30", som: false }],
    ["som não booleano", { tipo: "ajustes", autoAbrirSegundos: 0, som: "sim" }],
    ["som número", { tipo: "ajustes", autoAbrirSegundos: 0, som: 1 }],
    ["tipo errado", { tipo: "nao-lidas", n: 1 }],
    ["sem tipo", { autoAbrirSegundos: 0, som: false }],
  ])("recusa dado inválido (%s)", (_nome, dado) => {
    expect(modulo.ajustesDaMensagem(dado)).toBeNull();
  });
});

describe("ajustes e resposta - comportamento da bolha (Tarefa 10b)", () => {
  const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";
  const ORIGEM_CRM = "https://crm.exemplo.com.br";
  let janelaAtual: { postMessage: ReturnType<typeof vi.fn> } | null = null;

  afterEach(() => {
    document.querySelectorAll("script[src], iframe, button").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete requerer.cache[requerer.resolve(CAMINHO)];
    vi.useRealTimers();
    try {
      delete (window as unknown as Record<string, unknown>).AudioContext;
    } catch {
      // ignorar
    }
  });

  function montarComSrc(src: string): void {
    const script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
  }

  function montarComSrcEAttr(src: string, attrNome: string, attrValor: string): void {
    const script = document.createElement("script");
    script.src = src;
    script.setAttribute(attrNome, attrValor);
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
  }

  function montarNoDom(formatoparam: string): {
    bolha: HTMLButtonElement;
    iframe: HTMLIFrameElement;
    janela: { postMessage: ReturnType<typeof vi.fn> };
  } {
    const f = formatoparam === "embutido" ? `${SRC_CRM}?k=wck_abc&f=embutido` : `${SRC_CRM}?k=wck_abc&f=${formatoparam}`;
    if (formatoparam === "embutido") {
      const alvo = document.createElement("div");
      alvo.id = "webchat-aqui";
      document.body.appendChild(alvo);
      montarComSrcEAttr(f, "data-webchat-alvo", "#webchat-aqui");
    } else {
      montarComSrc(f);
    }
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const bolha = document.querySelector("button") as HTMLButtonElement;
    const janela = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: janela, configurable: true });
    janelaAtual = janela;
    return { bolha, iframe, janela };
  }

  function dispararMensagem(data: unknown, origin: string, source?: unknown): void {
    const evento = new Event("message");
    Object.defineProperty(evento, "data", { value: data });
    Object.defineProperty(evento, "origin", { value: origin });
    Object.defineProperty(evento, "source", { value: source === undefined ? janelaAtual : source });
    window.dispatchEvent(evento);
  }

  // ---------- auto-abrir ----------

  it("auto-abrir abre após N segundos no formato bolha", () => {
    vi.useFakeTimers();
    const { bolha, iframe } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    expect(iframe.style.display).toBe("none");
    vi.advanceTimersByTime(5000);
    expect(iframe.style.display).toBe("block");
    expect(bolha.getAttribute("aria-expanded")).toBe("true");
  });

  it("auto-abrir com 0 nunca abre sozinho", () => {
    vi.useFakeTimers();
    const { iframe } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: false }, ORIGEM_CRM);
    vi.advanceTimersByTime(60000);
    expect(iframe.style.display).toBe("none");
  });

  it("auto-abrir não abre se o visitante já clicou na bolha", () => {
    vi.useFakeTimers();
    const { bolha, iframe } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    fireEvent.click(bolha);
    expect(iframe.style.display).toBe("block");
    vi.advanceTimersByTime(5000);
    // já está aberto; não deve fechar nem reabrir
    expect(iframe.style.display).toBe("block");
  });

  it("auto-abrir em formato embutido não mexe no iframe: fica no alvo e sempre visível", () => {
    vi.useFakeTimers();
    const { iframe } = montarNoDom("embutido");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    vi.advanceTimersByTime(5000);
    expect(iframe.style.display).toBe("block");
    expect(iframe.style.position).toBe("static");
    expect(iframe.parentElement?.id).toBe("webchat-aqui");
  });

  it("auto-abrir não abre em formato pagina", () => {
    vi.useFakeTimers();
    const { iframe } = montarNoDom("pagina");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    vi.advanceTimersByTime(5000);
    expect(iframe.style.display).toBe("none");
  });

  it("segundo ajustes não reagenda o auto-abrir", () => {
    vi.useFakeTimers();
    const { iframe } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM);
    vi.advanceTimersByTime(5000);
    // abriu uma vez só (continua aberto; não fecha e reabre)
    expect(iframe.style.display).toBe("block");
  });

  // ---------- badge ----------

  it("resposta com bolha fechada sobe o badge", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(badge.textContent).toBe("1");
    expect(badge.style.display).toBe("block");
  });

  it("badge para no teto 99", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    for (let i = 0; i < 120; i++) {
      dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    }
    expect(badge.textContent).toBe("99");
  });

  it("abrir a bolha zera o badge", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(badge.textContent).toBe("1");
    fireEvent.click(bolha);
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");
  });

  it("resposta com bolha aberta não conta", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    fireEvent.click(bolha);
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");
  });

  it("abrir e fechar não reativa o badge antigo", () => {
    const { bolha, iframe } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    // 3 respostas com a bolha fechada
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(badge.textContent).toBe("3");

    // abrir zera o contador
    fireEvent.click(bolha);
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");

    // fechar: o contador não volta a 3 (fica escondido, texto 0)
    fireEvent.click(bolha);
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");
    expect(iframe.style.display).toBe("none");
  });

  it("som toca com a bolha aberta (AudioContext instanciado) e badge não sobe", () => {
    const instanciados: unknown[] = [];
    class AudioContextDuble {
      constructor() {
        instanciados.push("constructor");
      }
      createOscillator() {
        return { start: () => {}, stop: () => {}, disconnect: () => {}, type: "", frequency: { setValueAtTime: () => {} } };
      }
      createGain() {
        return { gain: { setValueAtTime: () => {} }, connect: () => {} };
      }
      close() {
        return Promise.resolve();
      }
    }
    Object.defineProperty(window, "AudioContext", {
      value: AudioContextDuble,
      configurable: true,
      writable: true,
    });
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
    document.dispatchEvent(new Event("pointerdown"));
    fireEvent.click(bolha); // abre a bolha
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(instanciados).toHaveLength(1);
    // com a bolha aberta o badge não sobe
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");
  });

  // ---------- som ----------

  it("som toca bip com interação prévia (AudioContext instanciado)", () => {
    const instanciados: unknown[] = [];
    class AudioContextDuble {
      constructor() {
        instanciados.push("constructor");
      }
      createOscillator() {
        return { start: () => {}, stop: () => {}, disconnect: () => {}, type: "", frequency: { setValueAtTime: () => {} } };
      }
      createGain() {
        return { gain: { setValueAtTime: () => {} }, connect: () => {} };
      }
      close() {
        return Promise.resolve();
      }
    }
    Object.defineProperty(window, "AudioContext", {
      value: AudioContextDuble,
      configurable: true,
      writable: true,
    });
    const { bolha } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
    document.dispatchEvent(new Event("pointerdown"));
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(instanciados).toHaveLength(1);
  });

  it("duas respostas tocam dois bips com um AudioContext só", () => {
    const instanciados: unknown[] = [];
    const bips: unknown[] = [];
    class AudioContextDuble {
      currentTime = 0;
      destination = {};
      constructor() {
        instanciados.push("constructor");
      }
      createOscillator() {
        return { start: () => bips.push("start"), stop: () => {}, connect: () => {}, type: "", frequency: { setValueAtTime: () => {} } };
      }
      createGain() {
        return { gain: { setValueAtTime: () => {} }, connect: () => {} };
      }
    }
    Object.defineProperty(window, "AudioContext", { value: AudioContextDuble, configurable: true, writable: true });
    montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
    document.dispatchEvent(new Event("pointerdown"));
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(bips).toHaveLength(2);
    expect(instanciados).toHaveLength(1);
  });

  // ---------- embutido ----------

  it("embutido: iframe visível, position static e width 100% depois de montar", () => {
    const { iframe } = montarNoDom("embutido");
    expect(iframe.style.display).toBe("block");
    expect(iframe.style.position).toBe("static");
    expect(iframe.style.width).toBe("100%");
  });

  it("embutido: resposta não sobe contador nem toca bip", () => {
    const instanciados: unknown[] = [];
    class AudioContextDuble {
      constructor() {
        instanciados.push("constructor");
      }
      createOscillator() {
        return { start: () => {}, stop: () => {}, disconnect: () => {}, type: "", frequency: { setValueAtTime: () => {} } };
      }
      createGain() {
        return { gain: { setValueAtTime: () => {} }, connect: () => {} };
      }
      close() {
        return Promise.resolve();
      }
    }
    Object.defineProperty(window, "AudioContext", {
      value: AudioContextDuble,
      configurable: true,
      writable: true,
    });
    const { iframe } = montarNoDom("embutido");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
    document.dispatchEvent(new Event("pointerdown"));
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    // no embutido não há bolha nem contador (a janela está sempre à vista) e não há bip
    expect(document.querySelector("button")).toBeNull();
    expect(iframe.style.display).toBe("block");
    expect(instanciados).toHaveLength(0);
  });

  it("embutido: Escape no documento não muda o display do iframe", () => {
    const { iframe } = montarNoDom("embutido");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(iframe.style.display).toBe("block");
  });

  it("som true sem interação prévia não toca", () => {
    const instanciados: unknown[] = [];
    class AudioContextDuble {
      constructor() {
        instanciados.push("constructor");
      }
    }
    Object.defineProperty(window, "AudioContext", {
      value: AudioContextDuble,
      configurable: true,
      writable: true,
    });
    const { bolha } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(instanciados).toHaveLength(0);
  });

  it("som false não toca mesmo com interação", () => {
    const instanciados: unknown[] = [];
    class AudioContextDuble {
      constructor() {
        instanciados.push("constructor");
      }
    }
    Object.defineProperty(window, "AudioContext", {
      value: AudioContextDuble,
      configurable: true,
      writable: true,
    });
    const { bolha } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: false }, ORIGEM_CRM);
    document.dispatchEvent(new Event("pointerdown"));
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    expect(instanciados).toHaveLength(0);
  });

  it("sem AudioContext não lança", () => {
    const { bolha } = montarNoDom("bolha");
    const original = (window as unknown as Record<string, unknown>).AudioContext;
    try {
      delete (window as unknown as Record<string, unknown>).AudioContext;
      dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 0, som: true }, ORIGEM_CRM);
      document.dispatchEvent(new Event("pointerdown"));
      dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM);
    } finally {
      if (original) {
        Object.defineProperty(window, "AudioContext", { value: original, configurable: true });
      }
    }
  });

  // ---------- cercas para ajustes e resposta ----------

  it("ajustes de origem forjada é ignorado", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, "https://atacante.exemplo.com");
    vi.useFakeTimers();
    vi.advanceTimersByTime(60000);
    expect(badge.style.display).toBe("none");
  });

  it("resposta de outra janela é ignorada", () => {
    const { bolha } = montarNoDom("bolha");
    const badge = bolha.querySelector("span") as HTMLSpanElement;
    dispararMensagem({ tipo: "resposta" }, ORIGEM_CRM, {});
    expect(badge.textContent).toBe("0");
    expect(badge.style.display).toBe("none");
  });

  it("ajustes de source forjada não abre nem muda nada", () => {
    const { iframe } = montarNoDom("bolha");
    dispararMensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM, {});
    vi.useFakeTimers();
    vi.advanceTimersByTime(60000);
    expect(iframe.style.display).toBe("none");
  });
});

/** --- Tema da bolha: frase, imagem e cor vindas da rota de aparência --- */

describe("aparenciaDaResposta (tema da bolha)", () => {
  const VAZIA = { texto: null, imagem: null, cor: null, corTexto: null, janelaComTema: false };

  it("lê a frase, a imagem, a cor, a cor do texto e se a janela tem tema", () => {
    expect(
      modulo.aparenciaDaResposta({
        data: {
          texto: "Olá! Como posso ajudar?",
          imagem_url: "https://cdn.exemplo.com.br/mascote.gif",
          cor: "#0b3d91",
          cor_texto: "#ffffff",
          janela_com_tema: true,
        },
      }),
    ).toEqual({
      texto: "Olá! Como posso ajudar?",
      imagem: "https://cdn.exemplo.com.br/mascote.gif",
      cor: "#0b3d91",
      corTexto: "#ffffff",
      janelaComTema: true,
    });
  });

  it.each([
    ["tudo nulo (sem tema)", { data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false } }],
    ["sem data", { texto: "Oi" }],
    ["data que não é objeto", { data: "Oi" }],
    ["nulo", null],
    ["texto", "Oi"],
    ["erro da API", { error: { code: "not_found", message: "Not found." } }],
    ["só campos fora da régua", { data: { texto: "   ", imagem_url: "http://x.exemplo.com.br/a.png", cor: "red" } }],
    ["janela_com_tema que não é booleano", { data: { janela_com_tema: "sim" } }],
  ])("devolve null para %s", (_nome, corpo) => {
    expect(modulo.aparenciaDaResposta(corpo)).toBeNull();
  });

  it("só a janela com tema, sem tema de bolha: devolve o aviso, com a bolha vazia", () => {
    expect(
      modulo.aparenciaDaResposta({
        data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: true },
      }),
    ).toEqual({ ...VAZIA, janelaComTema: true });
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:image/svg+xml,<svg onload=alert(1)>"],
    ["http comum", "http://cdn.exemplo.com.br/a.png"],
    ["relativa", "/mascote.png"],
    ["protocolo relativo", "//cdn.exemplo.com.br/a.png"],
    ["longa demais", "https://cdn.exemplo.com.br/" + "a".repeat(300)],
    ["número", 5],
  ])("imagem inválida (%s) é ignorada, e a frase continua valendo", (_nome, imagem_url) => {
    expect(modulo.aparenciaDaResposta({ data: { texto: "Oi", imagem_url } })).toEqual({ ...VAZIA, texto: "Oi" });
  });

  it("frase acima de 60 caracteres é ignorada (não cortada), e a cor continua valendo", () => {
    expect(
      modulo.aparenciaDaResposta({ data: { texto: "a".repeat(61), cor: "#0b3d91", cor_texto: "#ffffff" } }),
    ).toEqual({ ...VAZIA, cor: "#0b3d91", corTexto: "#ffffff" });
  });

  it.each(["red", "#123", "#11223344", "rgb(0,0,0)", "#12345g", "#0b3d91;background:url(x)"])(
    "cor inválida (%j) é ignorada",
    (cor) => {
      expect(modulo.aparenciaDaResposta({ data: { texto: "Oi", cor, cor_texto: "#ffffff" } })).toEqual({
        ...VAZIA,
        texto: "Oi",
      });
    },
  );

  it("cor do texto inválida cai fora sem derrubar a cor", () => {
    expect(modulo.aparenciaDaResposta({ data: { cor: "#0b3d91", cor_texto: "branco" } })).toEqual({
      ...VAZIA,
      cor: "#0b3d91",
    });
  });
});

describe("tema da bolha - montagem no DOM (pílula com a frase e círculo na ponta)", () => {
  const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";
  const fetchOriginal = globalThis.fetch;
  let chamadas: Array<{ url: string; init: Record<string, unknown> }> = [];

  afterEach(() => {
    document.querySelectorAll("script[src], iframe, button, div").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete (window as unknown as Record<string, unknown>).matchMedia;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).animate;
    delete requerer.cache[requerer.resolve(CAMINHO)];
    globalThis.fetch = fetchOriginal;
    chamadas = [];
    vi.useRealTimers();
  });

  /** Troca o `fetch` por um que responde com o corpo dado (ou rejeita, com `null`). */
  function responderCom(corpo: unknown, ok = true): void {
    globalThis.fetch = ((url: string, init: Record<string, unknown>) => {
      chamadas.push({ url, init });
      if (corpo === null) return Promise.reject(new TypeError("fetch failed"));
      return Promise.resolve({ ok, status: ok ? 200 : 404, json: () => Promise.resolve(corpo) });
    }) as unknown as typeof fetch;
  }

  async function montar(src = `${SRC_CRM}?k=wck_abc`): Promise<HTMLButtonElement> {
    const script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
    // A resposta chega em microtarefas: duas voltas (json e leitura) mais uma de folga.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return document.querySelector("button") as HTMLButtonElement;
  }

  /** O texto próprio do botão, sem o contador, a frase nem o círculo. */
  function rotuloDe(bolha: HTMLButtonElement): string {
    return bolha.firstChild?.nodeValue ?? "";
  }

  const parte = (bolha: HTMLElement, nome: string) => bolha.querySelector<HTMLElement>(`[data-webchat="${nome}"]`);

  const dados = (extra: Record<string, unknown>) => ({
    data: { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false, ...extra },
  });

  it("pede a aparência à rota da bolha na origem do CRM, sem credencial, sem referrer e sem corpo", async () => {
    responderCom(dados({}));
    await montar();
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe("https://crm.exemplo.com.br/api/v1/webchat/bolha/wck_abc");
    expect(chamadas[0]!.init).toEqual({
      method: "GET",
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  });

  it("sem tema (tudo nulo), a bolha fica idêntica à de sempre", async () => {
    responderCom(dados({}));
    const bolha = await montar();
    expect(rotuloDe(bolha)).toBe("Chat");
    expect(bolha.style.background).toBe("rgb(31, 41, 55)");
    expect(bolha.style.color).toBe("rgb(255, 255, 255)");
    expect(bolha.style.height).toBe("48px");
    expect(bolha.style.padding).toBe("0px 18px");
    expect(bolha.style.right).toBe("20px");
    expect(bolha.style.bottom).toBe("20px");
    expect(bolha.style.filter).toBe("");
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat");
    expect(bolha.querySelector("img")).toBeNull();
    expect(bolha.children.length).toBe(1); // só o contador
  });

  it.each([
    ["a rede falha", null, true],
    ["a rota responde 404", { error: { code: "not_found", message: "Not found." } }, false],
    ["a resposta não é a esperada", { data: "<script>alert(1)</script>" }, true],
  ])("quando %s, a bolha fica como está e nada lança", async (_nome, corpo, ok) => {
    responderCom(corpo, ok);
    const bolha = await montar();
    expect(rotuloDe(bolha)).toBe("Chat");
    expect(bolha.style.background).toBe("rgb(31, 41, 55)");
    expect(bolha.children.length).toBe(1);
  });

  it("formato embutido não tem bolha e não pede aparência", async () => {
    responderCom(dados({ texto: "Oi" }));
    const alvo = document.createElement("div");
    alvo.id = "webchat-aqui";
    document.body.appendChild(alvo);
    const script = document.createElement("script");
    script.src = `${SRC_CRM}?k=wck_abc&f=embutido`;
    script.setAttribute("data-webchat-alvo", "#webchat-aqui");
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(chamadas).toHaveLength(0);
  });

  it("frase e cor, sem imagem: pílula branca com a frase e círculo na cor da bolha, com o balão de conversa", async () => {
    responderCom(dados({ texto: "Olá! Como posso ajudar?", cor: "#0b3d91", cor_texto: "#ffffff" }));
    const bolha = await montar();
    expect(rotuloDe(bolha)).toBe("");
    // O botão em si fica sem fundo: o desenho é da frase e do círculo.
    expect(bolha.style.padding).toBe("0px");
    expect(bolha.style.boxShadow).toBe("none");
    expect(bolha.style.filter).toContain("drop-shadow");
    const frase = parte(bolha, "frase")!;
    expect(frase.textContent).toBe("Olá! Como posso ajudar?");
    expect(frase.style.background).toBe("rgb(255, 255, 255)");
    const circulo = parte(bolha, "circulo")!;
    expect(circulo.style.width).toBe("76px");
    expect(circulo.style.borderRadius).toBe("50%");
    expect(circulo.style.background).toContain("linear-gradient");
    expect(circulo.style.background).toContain("rgb(11, 61, 145)");
    expect(circulo.querySelector("svg")).not.toBeNull();
    expect(bolha.querySelector("img")).toBeNull();
  });

  it("só a cor: círculo na cor da bolha, sem pílula", async () => {
    responderCom(dados({ cor: "#0b3d91", cor_texto: "#ffffff" }));
    const bolha = await montar();
    expect(parte(bolha, "frase")).toBeNull();
    expect(parte(bolha, "circulo")).not.toBeNull();
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat");
  });

  it("só a frase, sem cor: o círculo usa o cinza de sempre", async () => {
    responderCom(dados({ texto: "Fale com a gente" }));
    const bolha = await montar();
    expect(parte(bolha, "frase")!.textContent).toBe("Fale com a gente");
    expect(parte(bolha, "circulo")!.style.background).toContain("rgb(31, 41, 55)");
  });

  it("com frase, o nome acessível do botão inclui a frase, aberto e fechado", async () => {
    responderCom(dados({ texto: "Fale com a gente" }));
    const bolha = await montar();
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat: Fale com a gente");
    fireEvent.click(bolha);
    expect(bolha.getAttribute("aria-label")).toBe("Fechar chat: Fale com a gente");
  });

  it("frase com HTML entra como texto, sem virar elemento", async () => {
    responderCom(dados({ texto: "<img src=x onerror=alert(1)>" }));
    const bolha = await montar();
    const frase = parte(bolha, "frase")!;
    expect(frase.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(frase.children.length).toBe(0);
    expect(bolha.querySelector("img")).toBeNull();
  });

  it("imagem: entra decorativa e sem referrer, e só troca a bolha depois de carregar; ela sai do círculo por cima", async () => {
    responderCom(
      dados({
        texto: "Olá! Como posso ajudar?",
        imagem_url: "https://cdn.exemplo.com.br/mascote.gif",
        cor: "#0b3d91",
        cor_texto: "#ffffff",
      }),
    );
    const bolha = await montar();
    const imagem = bolha.querySelector("img") as HTMLImageElement;
    expect(imagem.getAttribute("src")).toBe("https://cdn.exemplo.com.br/mascote.gif");
    expect(imagem.getAttribute("alt")).toBe("");
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    // Ainda carregando: a bolha de sempre continua na tela.
    expect(imagem.style.display).toBe("none");
    expect(rotuloDe(bolha)).toBe("Chat");
    expect(parte(bolha, "circulo")).toBeNull();

    imagem.dispatchEvent(new Event("load"));

    const circulo = parte(bolha, "circulo")!;
    expect(circulo.contains(imagem)).toBe(true);
    expect(imagem.style.display).toBe("block");
    // Ancorada embaixo e mais alta que o círculo: é o que a faz "sair" por cima.
    expect(imagem.style.bottom).toBe("0px");
    expect(imagem.style.height).toBe("calc(100% + 6px)");
    expect(imagem.style.objectPosition).toBe("center bottom");
    expect(circulo.querySelector("svg")).toBeNull();
    expect(parte(bolha, "frase")!.textContent).toBe("Olá! Como posso ajudar?");
    expect(bolha.getAttribute("aria-label")).toBe("Abrir chat: Olá! Como posso ajudar?");
  });

  it("imagem que não carrega sai do botão, e vale a bolha do tema sem imagem", async () => {
    responderCom(dados({ texto: "Fale com a gente", imagem_url: "https://cdn.exemplo.com.br/sumiu.png", cor: "#0b3d91" }));
    const bolha = await montar();
    (bolha.querySelector("img") as HTMLImageElement).dispatchEvent(new Event("error"));
    expect(bolha.querySelector("img")).toBeNull();
    expect(parte(bolha, "frase")!.textContent).toBe("Fale com a gente");
    expect(parte(bolha, "circulo")!.querySelector("svg")).not.toBeNull();
  });

  it("o contador de não lidas vai sobre o círculo, em vermelho, e segue a contagem", async () => {
    responderCom(dados({ texto: "Oi", cor: "#0b3d91" }));
    const bolha = await montar();
    const contador = parte(bolha, "contador")!;
    expect(parte(bolha, "circulo")!.contains(contador)).toBe(true);
    expect(contador.getAttribute("aria-hidden")).toBe("true");
    expect(contador.style.background).toBe("rgb(255, 59, 92)");
    expect(contador.style.display).toBe("none");

    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const janela = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: janela, configurable: true });
    const ev = new Event("message");
    Object.defineProperty(ev, "data", { value: { tipo: "resposta" } });
    Object.defineProperty(ev, "origin", { value: "https://crm.exemplo.com.br" });
    Object.defineProperty(ev, "source", { value: janela });
    window.dispatchEvent(ev);
    expect(contador.textContent).toBe("1");
    expect(contador.style.display).toBe("block");
  });

  it("aberta, a bolha vira um botão redondo com × na cor da bolha, sem frase; fechada, volta", async () => {
    responderCom(dados({ texto: "Oi", imagem_url: "https://cdn.exemplo.com.br/m.png", cor: "#0b3d91", cor_texto: "#ffffff" }));
    const bolha = await montar();
    const imagem = bolha.querySelector("img") as HTMLImageElement;
    imagem.dispatchEvent(new Event("load"));
    const circulo = parte(bolha, "circulo")!;
    const frase = parte(bolha, "frase")!;
    const xis = parte(bolha, "fechar")!;
    expect(xis.style.display).toBe("none");

    fireEvent.click(bolha);
    expect(frase.style.display).toBe("none");
    expect(imagem.style.display).toBe("none");
    expect(xis.style.display).toBe("block");
    expect(xis.textContent).toBe("×");
    expect(xis.getAttribute("aria-hidden")).toBe("true");
    expect(circulo.style.width).toBe("60px");
    expect(circulo.style.background).toBe("rgb(11, 61, 145)");

    fireEvent.click(bolha);
    expect(frase.style.display).toBe("block");
    expect(imagem.style.display).toBe("block");
    expect(xis.style.display).toBe("none");
    expect(circulo.style.width).toBe("76px");
  });

  it("à direita o círculo fica na ponta (row); à esquerda, row-reverse", async () => {
    const corpo = dados({ texto: "Oi", cor: "#0b3d91" });
    responderCom(corpo);
    let bolha = await montar();
    expect(bolha.style.flexDirection).toBe("row");
    expect(bolha.style.right).toBe("22px");

    document.querySelectorAll("script[src], iframe, button").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    responderCom(corpo);
    bolha = await montar(`${SRC_CRM}?k=wck_abc&p=esquerda`);
    expect(bolha.style.flexDirection).toBe("row-reverse");
    expect(bolha.style.left).toBe("22px");
  });

  it("o círculo flutua; com reduzir movimento, não flutua nem entra com transição", async () => {
    const animar = vi.fn(() => ({ cancel: vi.fn() }));
    (HTMLElement.prototype as unknown as Record<string, unknown>).animate = animar;
    responderCom(dados({ texto: "Oi", cor: "#0b3d91" }));
    let bolha = await montar();
    expect(animar).toHaveBeenCalledTimes(1);
    expect(parte(bolha, "frase")!.style.transition).toContain("opacity");

    document.querySelectorAll("script[src], iframe, button").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    animar.mockClear();
    (window as unknown as Record<string, unknown>).matchMedia = (consulta: string) => ({
      matches: consulta.includes("prefers-reduced-motion"),
    });
    responderCom(dados({ texto: "Oi", cor: "#0b3d91" }));
    bolha = await montar();
    expect(animar).not.toHaveBeenCalled();
    expect(parte(bolha, "frase")!.style.transition).toBe("");
    expect(parte(bolha, "circulo")!.style.transition).toBe("");
  });

  it("aberta, a flutuação para; desmontar também a cancela", async () => {
    const cancelar = vi.fn();
    (HTMLElement.prototype as unknown as Record<string, unknown>).animate = vi.fn(() => ({ cancel: cancelar }));
    responderCom(dados({ texto: "Oi", cor: "#0b3d91" }));
    const bolha = await montar();
    fireEvent.click(bolha);
    expect(cancelar).toHaveBeenCalledTimes(1);
    fireEvent.click(bolha); // fecha: volta a flutuar
    (window as unknown as { __webchat: { remover: () => void } }).__webchat.remover();
    expect(cancelar).toHaveBeenCalledTimes(2);
  });

  it("aparência que chega depois de desmontar não mexe em nada", async () => {
    let resolver: (valor: unknown) => void = () => undefined;
    globalThis.fetch = (() =>
      new Promise((r) => {
        resolver = r;
      })) as unknown as typeof fetch;
    const bolha = await montar();
    (window as unknown as { __webchat: { remover: () => void } }).__webchat.remover();
    resolver({ ok: true, json: () => Promise.resolve(dados({ texto: "Oi", cor: "#0b3d91" })) });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(rotuloDe(bolha)).toBe("Chat");
    expect(bolha.style.background).toBe("rgb(31, 41, 55)");
  });

  it("o foco continua visível na bolha com tema", async () => {
    responderCom(dados({ texto: "Oi", cor: "#0b3d91", cor_texto: "#ffffff" }));
    const bolha = await montar();
    bolha.dispatchEvent(new Event("focus"));
    expect(bolha.style.outline).toContain("3px");
    bolha.dispatchEvent(new Event("blur"));
    expect(bolha.style.outline).toBe("");
  });

  it("janela com tema e bolha sem tema: a bolha fica a de sempre, e o quadro abre no tamanho do tema", async () => {
    Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
    responderCom(dados({ janela_com_tema: true }));
    const bolha = await montar();
    expect(rotuloDe(bolha)).toBe("Chat");
    expect(bolha.children.length).toBe(1);
    fireEvent.click(bolha);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe.style.width).toBe("396px");
    expect(iframe.style.bottom).toBe("88px");
  });
});

/** --- Janela com tema: o quadro do protótipo e a abertura suave --- */

describe("janela com tema - quadro e abertura", () => {
  const SRC_CRM = "https://crm.exemplo.com.br/webchat.js";
  const ORIGEM_CRM = "https://crm.exemplo.com.br";
  const larguraOriginal = window.innerWidth;

  afterEach(() => {
    document.querySelectorAll("script[src], iframe, button").forEach((el) => el.remove());
    delete (window as unknown as Record<string, unknown>).__webchatMontado;
    delete (window as unknown as Record<string, unknown>).matchMedia;
    delete requerer.cache[requerer.resolve(CAMINHO)];
    Object.defineProperty(window, "innerWidth", { value: larguraOriginal, configurable: true });
    vi.useRealTimers();
  });

  function montar(src = `${SRC_CRM}?k=wck_abc`, largura = 1200): {
    bolha: HTMLButtonElement;
    iframe: HTMLIFrameElement;
    janela: { postMessage: ReturnType<typeof vi.fn> };
  } {
    Object.defineProperty(window, "innerWidth", { value: largura, configurable: true });
    const script = document.createElement("script");
    script.src = src;
    document.head.appendChild(script);
    delete requerer.cache[requerer.resolve(CAMINHO)];
    requerer(CAMINHO);
    const iframe = document.querySelector("iframe") as HTMLIFrameElement;
    const bolha = document.querySelector("button") as HTMLButtonElement;
    const janela = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: janela, configurable: true });
    return { bolha, iframe, janela };
  }

  function mensagem(data: unknown, origin: string, source: unknown): void {
    const ev = new Event("message");
    Object.defineProperty(ev, "data", { value: data });
    Object.defineProperty(ev, "origin", { value: origin });
    Object.defineProperty(ev, "source", { value: source });
    window.dispatchEvent(ev);
  }

  it("sem tema, o quadro abre como sempre: 380 por 600, cantos de 12, sem transição", () => {
    const { bolha, iframe } = montar();
    fireEvent.click(bolha);
    expect(iframe.style.width).toBe("380px");
    expect(iframe.style.height).toBe("600px");
    expect(iframe.style.borderRadius).toBe("12px");
    expect(iframe.style.right).toBe("20px");
    expect(iframe.style.bottom).toBe("88px");
    expect(iframe.style.transition).toBe("");
    expect(iframe.style.opacity).toBe("");
    expect(iframe.style.transform).toBe("");
  });

  it("com tema, o quadro tem 396 por 660 (até a altura da tela), cantos de 24 e sombra forte", () => {
    const { bolha, iframe, janela } = montar();
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.width).toBe("396px");
    expect(iframe.style.height).toBe("660px");
    // O jsdom reordena a conta (calc(-120px + 100vh)): confere as duas parcelas.
    expect(iframe.style.maxHeight).toContain("100vh");
    expect(iframe.style.maxHeight).toContain("120px");
    expect(iframe.style.borderRadius).toBe("24px");
    expect(iframe.style.right).toBe("22px");
    expect(iframe.style.boxShadow).toContain("70px");
  });

  it("com tema, abre crescendo do canto da bolha, com escala e opacidade", () => {
    vi.useFakeTimers();
    const { bolha, iframe, janela } = montar();
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.opacity).toBe("0");
    expect(iframe.style.transform).toContain("scale(0.94)");
    expect(iframe.style.transformOrigin).toBe("100% 100%");
    vi.advanceTimersByTime(30);
    expect(iframe.style.opacity).toBe("1");
    expect(iframe.style.transition).toContain("transform");
    expect(iframe.style.transform).toBe("none");
  });

  it("à esquerda, o quadro com tema cresce do canto esquerdo", () => {
    const { bolha, iframe, janela } = montar(`${SRC_CRM}?k=wck_abc&p=esquerda`);
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.left).toBe("22px");
    expect(iframe.style.transformOrigin).toBe("0px 100%");
  });

  it("com reduzir movimento, o quadro com tema aparece de uma vez", () => {
    (window as unknown as Record<string, unknown>).matchMedia = (consulta: string) => ({
      matches: consulta.includes("prefers-reduced-motion"),
    });
    const { bolha, iframe, janela } = montar();
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.borderRadius).toBe("24px");
    expect(iframe.style.transition).toBe("");
    expect(iframe.style.opacity).toBe("");
  });

  it.each([
    [560, "100%", "0px"],
    [561, "396px", "24px"],
  ])("com tema, em tela de %i px de largura a janela tem %s de largura", (largura, esperada, cantos) => {
    const { bolha, iframe, janela } = montar(`${SRC_CRM}?k=wck_abc`, largura);
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.width).toBe(esperada);
    expect(iframe.style.borderRadius).toBe(cantos);
  });

  it("sem tema, a tela cheia continua começando em 480 px", () => {
    const { bolha, iframe } = montar(`${SRC_CRM}?k=wck_abc`, 520);
    fireEvent.click(bolha);
    expect(iframe.style.width).toBe("380px");
  });

  it("aviso de origem ou de janela forjada é ignorado", () => {
    const { bolha, iframe, janela } = montar();
    mensagem({ tipo: "tema" }, "https://atacante.exemplo.com", janela);
    mensagem({ tipo: "tema" }, ORIGEM_CRM, {});
    fireEvent.click(bolha);
    expect(iframe.style.borderRadius).toBe("12px");
    expect(iframe.style.transition).toBe("");
  });

  it("painel na lateral continua sem canto arredondado, mesmo com tema", () => {
    const { bolha, iframe, janela } = montar(`${SRC_CRM}?k=wck_abc&f=painel`);
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    expect(iframe.style.borderRadius).toBe("0px");
  });

  it("abertura automática com tema também é suave", () => {
    vi.useFakeTimers();
    // A abertura automática só existe com o formato dito no código colado (`f=bolha`).
    const { iframe, janela } = montar(`${SRC_CRM}?k=wck_abc&f=bolha`);
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    mensagem({ tipo: "ajustes", autoAbrirSegundos: 5, som: false }, ORIGEM_CRM, janela);
    vi.advanceTimersByTime(5000);
    expect(iframe.style.display).toBe("block");
    expect(iframe.style.opacity).toBe("0");
    vi.advanceTimersByTime(30);
    expect(iframe.style.opacity).toBe("1");
  });

  it("desmontar com a abertura suave pendente não deixa timer para trás", () => {
    vi.useFakeTimers();
    const { bolha, janela } = montar();
    mensagem({ tipo: "tema" }, ORIGEM_CRM, janela);
    fireEvent.click(bolha);
    (window as unknown as { __webchat: { remover: () => void } }).__webchat.remover();
    expect(vi.getTimerCount()).toBe(0);
  });
});
