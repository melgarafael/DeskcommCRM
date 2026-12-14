/**
 * O tema por canal na janela do chat no site (`public/webchat-janela.js`).
 *
 * Vizinho de `webchat-janela-cliente.test.ts`, com a mesma bancada: o DOM sai de `montarJanela`
 * (o mesmo HTML que o servidor entrega) e `iniciar` é dirigido por um `fetch` falso no jsdom.
 * Aqui a configuração que o script lê é a que o SERVIDOR gerou (`#webchat-config`), sem troca:
 * é o par servidor + script que está em prova.
 *
 * A régua de todo caso: sem campo de tema, o que o script desenha é o de sempre.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";
import type { ConfiguracaoDoChat } from "@/lib/channels/webchat/config";
import { montarJanela } from "@/lib/channels/webchat/janela-html";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

interface Modulo {
  iniciar: (opcoes: Record<string, unknown>) => unknown;
}

// import.meta.url não é um file: dentro do jsdom; a raiz do repositório é o cwd do vitest.
const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const requerer = createRequire(CAMINHO);
const modulo = requerer(CAMINHO) as Modulo;

const MARCA: MarcaDeSaida = {
  nome: "Loja Exemplo",
  logoUrl: null,
  accent: "#506d48",
  accentFg: "#ffffff",
  origens: { nome: "padrao", cor: "padrao" },
};

/** Sem coleta: o aceite leva direto à conversa. */
const SEM_COLETA = { coleta: { nome: "oculto", telefone: "oculto", email: "oculto" } } as const;

/** Troca o conteúdo do body pelo documento gerado pelo servidor, sem a propriedade de HTML bruto. */
function montarDom(html: string) {
  const documento = new DOMParser().parseFromString(html, "text/html");
  document.body.textContent = "";
  Array.from(documento.body.childNodes).forEach((no) =>
    document.body.appendChild(document.importNode(no, true)),
  );
}

interface Chamada {
  url: string;
  init: { method?: string; headers?: Record<string, string>; body?: string };
}

function json(status: number, corpo: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: () => Promise.resolve(corpo),
    body: null,
  };
}

/** Resposta de fluxo: o corpo é um leitor de pedaços de texto. */
function stream(pedacos: string[]) {
  let i = 0;
  const leitor = {
    read: () =>
      Promise.resolve(
        i < pedacos.length ? { done: false, value: pedacos[i++] } : { done: true, value: undefined },
      ),
  };
  return {
    status: 200,
    ok: true,
    headers: { get: () => null },
    json: () => Promise.resolve(null),
    body: { getReader: () => leitor },
  };
}

function evento(id: string, texto: string, extra: Record<string, unknown> = {}): string {
  return `event: mensagem\ndata: ${JSON.stringify({ id, texto, em: "2026-11-21T10:00:00Z", ...extra })}\n\n`;
}

interface Bancada {
  chamadas: Chamada[];
  pai: { postMessage: ReturnType<typeof vi.fn> };
  agendados: Array<{ fn: () => void; ms: number }>;
  /** Empurra mais eventos: a próxima abertura do fluxo (a janela reabre sozinha) os entrega. */
  proximosEventos: (pedacos: string[]) => void;
}

const esperarTudo = () => new Promise<void>((r) => setTimeout(r, 0));

interface Opcoes {
  eventos?: string[];
  atendimento?: { estado: string; abre_em: string | null; aviso: string | null };
  mensagens?: (corpo: Record<string, unknown>) => unknown;
  abertura?: (corpo: Record<string, unknown>) => unknown;
  extras?: Record<string, unknown>;
}

async function abrirJanela(config: ConfiguracaoDoChat, opcoes: Opcoes = {}): Promise<Bancada> {
  montarDom(
    montarJanela({
      chave: "wck_teste",
      marca: MARCA,
      config,
      controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: null },
      origens: [],
    }).html,
  );
  const chamadas: Chamada[] = [];
  const filas: string[][] = [opcoes.eventos ?? []];
  const fetchFn = (url: string, init: Chamada["init"] = {}) => {
    chamadas.push({ url, init });
    if (url.endsWith("/sessao")) {
      return Promise.resolve(
        json(200, {
          data: {
            token: "T1",
            visitante_id: "v1",
            configuracao: {},
            atendimento: opcoes.atendimento ?? { estado: "aberto", abre_em: null, aviso: null },
          },
        }),
      );
    }
    if (url.endsWith("/eventos")) return Promise.resolve(stream(filas.shift() ?? []));
    if (url.endsWith("/abertura")) {
      const corpo = JSON.parse(String(init.body)) as Record<string, unknown>;
      return Promise.resolve(opcoes.abertura ? opcoes.abertura(corpo) : json(201, { data: { status: "aberta" } }));
    }
    if (url.endsWith("/mensagens")) {
      const corpo = JSON.parse(String(init.body)) as Record<string, unknown>;
      return Promise.resolve(
        opcoes.mensagens ? opcoes.mensagens(corpo) : json(201, { data: { mensagem_id: corpo.mensagem_id, status: "queued" } }),
      );
    }
    return Promise.reject(new Error("rota inesperada: " + url));
  };
  const agendados: Bancada["agendados"] = [];
  const pai = { postMessage: vi.fn() };
  const mapa = new Map<string, string>();
  modulo.iniciar({
    documento: document,
    janela: window,
    pai,
    fetch: fetchFn,
    agendar: (fn: () => void, ms: number) => {
      agendados.push({ fn, ms });
    },
    armazenamento: {
      getItem: (k: string) => mapa.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mapa.set(k, v);
      },
      removeItem: (k: string) => {
        mapa.delete(k);
      },
    },
    caminho: "/chat/wck_teste",
    ...opcoes.extras,
  });
  await esperarTudo();
  return { chamadas, pai, agendados, proximosEventos: (pedacos) => filas.push(pedacos) };
}

function botao(texto: string): HTMLButtonElement {
  const achado = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === texto);
  if (!achado) throw new Error("botão ausente: " + texto);
  return achado;
}

async function aceitar(): Promise<void> {
  botao("Aceitar e continuar").click();
  await esperarTudo();
}

async function digitarEEnviar(texto: string): Promise<void> {
  const campo = document.getElementById("webchat-texto") as HTMLTextAreaElement;
  campo.value = texto;
  campo.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await esperarTudo();
}

/** Reabre o fluxo de respostas (a janela agenda a reabertura quando o fluxo fecha). */
async function reabrirFluxo(b: Bancada): Promise<void> {
  const proximo = b.agendados.shift();
  if (!proximo) throw new Error("nenhuma reabertura agendada");
  proximo.fn();
  await esperarTudo();
}

function corposDeMensagens(b: Bancada): Array<Record<string, unknown>> {
  return b.chamadas
    .filter((c) => c.url.endsWith("/mensagens"))
    .map((c) => JSON.parse(String(c.init.body)) as Record<string, unknown>);
}

function linhas(tipo: "visitante" | "atendente"): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".msg-" + tipo));
}

beforeEach(() => {
  document.body.textContent = "";
});

afterEach(() => {
  document.body.textContent = "";
  delete (window as unknown as Record<string, unknown>).matchMedia;
});

// Usados pelos blocos que as entregas seguintes acrescentam a este arquivo.
void reabrirFluxo;
void corposDeMensagens;

describe("balões e botões: sem tema, o desenho de sempre", () => {
  it("o balão do visitante e o do atendente saem com os estilos de antes do tema", async () => {
    await abrirJanela({ ...SEM_COLETA, saudacao: "Olá!" }, { eventos: [evento("m1", "Resposta")] });
    await aceitar();
    await digitarEEnviar("Oi");

    const visitante = linhas("visitante")[0]!;
    expect(visitante.style.background).toBe("var(--cor)");
    expect(visitante.style.color).toBe("var(--cor-texto)");
    expect(visitante.style.borderRadius).toBe("10px");
    expect(visitante.style.padding).toBe("0.5rem 0.7rem");
    expect(visitante.style.boxShadow).toBe("");

    for (const atendente of linhas("atendente")) {
      expect(atendente.style.background).toBe("rgb(243, 244, 246)");
      expect(atendente.style.borderRadius).toBe("10px");
      expect(atendente.style.boxShadow).toBe("");
    }
  });

  it("as respostas rápidas saem com a cor do chat", async () => {
    await abrirJanela({ ...SEM_COLETA, respostas_rapidas: ["Sim"] });
    await aceitar();
    expect(botao("Sim").style.background).toBe("var(--cor)");
    expect(botao("Sim").style.borderRadius).toBe("8px");
  });
});

describe("balões e botões: com tema", () => {
  const TEMA = { ...SEM_COLETA, cor: "#0b3d91", cor_secundaria: "#ff5500" } as const;

  it("o balão do visitante usa a cor secundária, com cantos e sombra", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    await digitarEEnviar("Oi");

    const visitante = linhas("visitante")[0]!;
    expect(visitante.style.background).toBe("var(--cor-2)");
    expect(visitante.style.color).toBe("var(--cor-2-texto)");
    // O jsdom encurta "16px 16px 4px 16px" (o quarto canto repete o segundo).
    expect(visitante.style.borderRadius).toBe("16px 16px 4px");
    expect(visitante.style.boxShadow).not.toBe("");
    // A hora herda a cor do balão, em vez do cinza fixo.
    expect((visitante.querySelector(".msg-hora") as HTMLElement).style.color).toBe("inherit");
  });

  it("o balão do atendente (resposta e saudação) fica claro, com cantos e sombra", async () => {
    await abrirJanela({ ...TEMA, saudacao: "Olá!" }, { eventos: [evento("m1", "Resposta")] });
    await aceitar();

    const atendentes = linhas("atendente");
    expect(atendentes.map((l) => l.textContent)).toEqual(expect.arrayContaining(["Olá!"]));
    expect(atendentes.length).toBe(2);
    for (const atendente of atendentes) {
      expect(atendente.style.background).toBe("rgb(255, 255, 255)");
      expect(atendente.style.borderRadius).toBe("16px 16px 16px 4px");
      expect(atendente.style.boxShadow).not.toBe("");
    }
  });

  it("as respostas rápidas usam a cor secundária", async () => {
    await abrirJanela({ ...TEMA, respostas_rapidas: ["Sim"] });
    await aceitar();
    expect(botao("Sim").style.background).toBe("var(--cor-2)");
    expect(botao("Sim").style.color).toBe("var(--cor-2-texto)");
  });

  it("os botões de abertura usam a cor secundária", async () => {
    await abrirJanela({
      ...TEMA,
      aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
    });
    await aceitar();
    expect(botao("Vendas").style.background).toBe("var(--cor-2)");
  });

  it("tema sem cor secundária (só a fonte) também veste os balões", async () => {
    await abrirJanela({ ...SEM_COLETA, fonte: "sora" });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(linhas("visitante")[0]!.style.background).toBe("var(--cor-2)");
  });
});

describe("linha Online do tema", () => {
  it("com o atendimento aberto, a linha fica à vista", async () => {
    await abrirJanela({ ...SEM_COLETA, mostrar_online: true });
    const status = document.querySelector(".cabecalho .status") as HTMLElement;
    expect(status.textContent).toBe("Online");
    expect(status.style.display).toBe("");
  });

  it("fora do horário, a linha some: a janela não diz Online quando não há atendimento", async () => {
    await abrirJanela(
      { ...SEM_COLETA, mostrar_online: true },
      { atendimento: { estado: "fechado", abre_em: null, aviso: null } },
    );
    expect((document.querySelector(".cabecalho .status") as HTMLElement).style.display).toBe("none");
  });

  it("sem mostrar_online não existe linha de status", async () => {
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" });
    expect(document.querySelector(".cabecalho .status")).toBeNull();
  });
});

describe("links nas mensagens recebidas (vale com e sem tema)", () => {
  function paragrafoCom(texto: string): HTMLElement {
    const achado = Array.from(document.querySelectorAll<HTMLElement>(".msg-atendente .msg-texto")).find(
      (p) => p.textContent === texto,
    );
    if (!achado) throw new Error("mensagem ausente: " + texto);
    return achado;
  }

  it("o endereço vira <a> com target e rel seguros, e o resto do texto fica como texto", async () => {
    const texto = "Veja em https://loja.example.com/produto?id=1. Qualquer dúvida, chame.";
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", texto)] });
    await aceitar();

    const p = paragrafoCom(texto);
    const links = p.querySelectorAll("a");
    expect(links).toHaveLength(1);
    const link = links[0]!;
    expect(link.getAttribute("href")).toBe("https://loja.example.com/produto?id=1");
    expect(link.textContent).toBe("https://loja.example.com/produto?id=1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    // O único elemento dentro do parágrafo é o link: o resto são nós de texto.
    expect(p.children.length).toBe(1);
    expect(Array.from(p.childNodes).map((n) => n.nodeType)).toEqual([3, 1, 3]);
  });

  it("mensagem sem endereço continua com um nó de texto só, sem elemento filho", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", "Sem link aqui.")] });
    await aceitar();
    const p = paragrafoCom("Sem link aqui.");
    expect(p.children.length).toBe(0);
    expect(p.childNodes.length).toBe(1);
  });

  it.each([
    ["marcação de script", "<script>alert(1)</script> veja https://loja.example.com/a"],
    ["imagem com onerror", "<img src=x onerror=alert(1)> https://loja.example.com/a"],
    ["âncora pronta", '<a href="javascript:alert(1)">clique</a> https://loja.example.com/a'],
  ])("texto com %s: a marcação aparece escrita, e só o endereço http vira elemento", async (_nome, texto) => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", texto)] });
    await aceitar();
    const p = paragrafoCom(texto);
    expect(p.querySelector("script")).toBeNull();
    expect(p.querySelector("img")).toBeNull();
    expect(p.children.length).toBe(1);
    expect(p.children[0]!.tagName).toBe("A");
    expect(p.children[0]!.getAttribute("href")).toBe("https://loja.example.com/a");
  });

  it.each(["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)"])(
    "%j não vira link",
    async (texto) => {
      await abrirJanela(SEM_COLETA, { eventos: [evento("m1", texto)] });
      await aceitar();
      expect(paragrafoCom(texto).querySelector("a")).toBeNull();
    },
  );

  it("a saudação também ganha link", async () => {
    await abrirJanela({ ...SEM_COLETA, saudacao: "Olá! Nosso site: https://loja.example.com" });
    const p = paragrafoCom("Olá! Nosso site: https://loja.example.com");
    expect(p.querySelector("a")!.getAttribute("href")).toBe("https://loja.example.com");
  });

  it("o que o visitante digita não vira link", async () => {
    await abrirJanela(SEM_COLETA);
    await aceitar();
    await digitarEEnviar("meu site é https://visitante.example.com");
    const p = linhas("visitante")[0]!.querySelector(".msg-texto") as HTMLElement;
    expect(p.textContent).toBe("meu site é https://visitante.example.com");
    expect(p.querySelector("a")).toBeNull();
  });

  it("com tema, o link herda a cor do balão", async () => {
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" }, { eventos: [evento("m1", "https://loja.example.com")] });
    await aceitar();
    expect(paragrafoCom("https://loja.example.com").querySelector("a")!.style.color).toBe("inherit");
  });
});
