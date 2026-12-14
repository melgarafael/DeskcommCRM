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
import type { ConfiguracaoDoChat, TemaDoChat } from "@/lib/channels/webchat/config";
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
  /** A próxima abertura do fluxo recebe esta resposta pronta (um 401, por exemplo), e não um fluxo. */
  proximaRespostaDoFluxo: (resposta: { status: number }) => void;
}

const esperarTudo = () => new Promise<void>((r) => setTimeout(r, 0));

interface Opcoes {
  eventos?: string[];
  atendimento?: { estado: string; abre_em: string | null; aviso: string | null };
  mensagens?: (corpo: Record<string, unknown>) => unknown;
  abertura?: (corpo: Record<string, unknown>) => unknown;
  extras?: Record<string, unknown>;
}

/** Os campos que moram em `metadata.webchat_tema`, a chave irmã da configuração. */
const CAMPOS_DO_TEMA = [
  "bolha",
  "cor_secundaria",
  "fonte",
  "mostrar_online",
  "avatar_tamanho",
  "mostrar_digitando",
] as const;

/**
 * Os casos escrevem configuração e tema num objeto só. Aqui eles são separados como o banco
 * guarda (`webchat` e `webchat_tema`), e é assim que chegam a `montarJanela`.
 */
function separar(tudo: ConfiguracaoDoChat & TemaDoChat): { config: ConfiguracaoDoChat; tema: TemaDoChat } {
  const config: Record<string, unknown> = { ...tudo };
  const tema: Record<string, unknown> = {};
  for (const campo of CAMPOS_DO_TEMA) {
    if (campo in config) {
      tema[campo] = config[campo];
      delete config[campo];
    }
  }
  return { config: config as ConfiguracaoDoChat, tema: tema as TemaDoChat };
}

async function abrirJanela(tudo: ConfiguracaoDoChat & TemaDoChat, opcoes: Opcoes = {}): Promise<Bancada> {
  montarDom(
    montarJanela({
      chave: "wck_teste",
      marca: MARCA,
      ...separar(tudo),
      controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: null },
      origens: [],
    }).html,
  );
  const chamadas: Chamada[] = [];
  const filas: Array<string[] | { status: number }> = [opcoes.eventos ?? []];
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
    if (url.endsWith("/eventos")) {
      const proximo = filas.shift() ?? [];
      return Promise.resolve(Array.isArray(proximo) ? stream(proximo) : proximo);
    }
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
  return {
    chamadas,
    pai,
    agendados,
    proximosEventos: (pedacos) => filas.push(pedacos),
    proximaRespostaDoFluxo: (resposta) => filas.push(resposta),
  };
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

describe("botões de opção vindos da resposta (vale com e sem tema)", () => {
  const COM_OPCOES = "Qual assunto?\n[[Orçamento]]\n[[Suporte]]";

  function grupo(): HTMLElement | null {
    return document.querySelector<HTMLElement>('[role="group"].opcoes');
  }

  function rotulos(): string[] {
    return Array.from(grupo()?.querySelectorAll("button") ?? []).map((b) => b.textContent ?? "");
  }

  function textoDoUltimoBalao(): string {
    const todos = linhas("atendente");
    return todos[todos.length - 1]!.querySelector(".msg-texto")?.textContent ?? "";
  }

  it("mostra o texto sem as linhas de marcador e desenha os rótulos como botões abaixo do balão", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();

    expect(textoDoUltimoBalao()).toBe("Qual assunto?");
    expect(document.body.textContent).not.toContain("[[");
    expect(rotulos()).toEqual(["Orçamento", "Suporte"]);
    // O grupo vem logo depois do balão, dentro da lista de mensagens.
    const main = document.getElementById("webchat-mensagens")!;
    expect(main.lastElementChild).toBe(grupo());
    expect(grupo()!.previousElementSibling).toBe(linhas("atendente").pop());
  });

  it("são botões de verdade, num grupo com nome, alcançáveis pelo teclado", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();

    expect(grupo()!.getAttribute("aria-label")).toBe("Opções de resposta");
    for (const b of Array.from(grupo()!.querySelectorAll("button"))) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("type")).toBe("button");
      expect(b.tabIndex).toBe(0);
      expect(b.disabled).toBe(false);
    }
  });

  it("o foco fica visível no botão de opção", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    const b = botao("Orçamento");
    b.dispatchEvent(new Event("focus"));
    expect(b.style.outline).toContain("3px");
    b.dispatchEvent(new Event("blur"));
    expect(b.style.outline).toBe("");
  });

  it("clique envia o rótulo como mensagem do visitante, pelo caminho de envio, e os botões somem", async () => {
    const b = await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    botao("Suporte").click();
    await esperarTudo();

    const corpos = corposDeMensagens(b);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.texto).toBe("Suporte");
    expect(corpos[0]!.mensagem_id).toEqual(expect.any(String));
    // Primeira mensagem do visitante: leva o aceite, como a digitada levaria.
    expect(corpos[0]!.aceite).toEqual({ versao: "v1" });
    expect(linhas("visitante")[0]!.querySelector(".msg-texto")!.textContent).toBe("Suporte");
    expect(grupo()).toBeNull();
  });

  it("o clique não apaga o que o visitante já tinha digitado no campo", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    const campo = document.getElementById("webchat-texto") as HTMLTextAreaElement;
    campo.value = "rascunho";
    botao("Suporte").click();
    await esperarTudo();
    expect(campo.value).toBe("rascunho");
  });

  it("digitar outra coisa também tira os botões", async () => {
    const b = await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    await digitarEEnviar("Nenhuma das duas");
    expect(grupo()).toBeNull();
    expect(corposDeMensagens(b)[0]!.texto).toBe("Nenhuma das duas");
  });

  it("chegar outra mensagem tira os botões da anterior; só a última recebida tem botões", async () => {
    const b = await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(rotulos()).toEqual(["Orçamento", "Suporte"]);

    b.proximosEventos([evento("m2", "Só um aviso, sem opções.")]);
    await reabrirFluxo(b);
    expect(grupo()).toBeNull();

    b.proximosEventos([evento("m3", "E agora?\n[[Sim]]\n[[Não]]")]);
    await reabrirFluxo(b);
    expect(rotulos()).toEqual(["Sim", "Não"]);
    expect(document.querySelectorAll(".opcoes")).toHaveLength(1);
  });

  it("duas mensagens com opções no mesmo fluxo: ficam só os botões da segunda", async () => {
    await abrirJanela(SEM_COLETA, {
      eventos: [evento("m1", COM_OPCOES) + evento("m2", "Outra pergunta\n[[A]]\n[[B]]")],
    });
    await aceitar();
    expect(rotulos()).toEqual(["A", "B"]);
    expect(document.querySelectorAll(".opcoes")).toHaveLength(1);
    // O texto da primeira continua sem os marcadores.
    expect(linhas("atendente").map((l) => l.querySelector(".msg-texto")?.textContent)).toEqual([
      "Qual assunto?",
      "Outra pergunta",
    ]);
  });

  it("rótulo com marcação entra como texto, sem virar elemento", async () => {
    await abrirJanela(SEM_COLETA, {
      eventos: [evento("m1", "Escolha\n[[<script>alert(1)</script>]]\n[[<img src=x onerror=alert(1)>]]")],
    });
    await aceitar();
    expect(rotulos()).toEqual(["<script>alert(1)</script>", "<img src=x onerror=alert(1)>"]);
    expect(grupo()!.querySelector("script")).toBeNull();
    expect(grupo()!.querySelector("img")).toBeNull();
    for (const b of Array.from(grupo()!.querySelectorAll("button"))) expect(b.children.length).toBe(0);
  });

  it.each([
    ["marcador no meio do texto", "Responda [[Sim]] ou [[Não]] por favor"],
    ["marcador sem fechar", "Escolha\n[[Sim"],
    ["rótulo vazio", "Escolha\n[[Sim]]\n[[ ]]"],
    ["nove botões", "Escolha\n" + Array.from({ length: 9 }, (_, i) => `[[Opção ${i + 1}]]`).join("\n")],
    ["rótulo com 61 caracteres", "Escolha\n[[" + "a".repeat(61) + "]]"],
  ])("%s: não trata como botão e mostra o texto como veio", async (_nome, texto) => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", texto)] });
    await aceitar();
    expect(grupo()).toBeNull();
    expect(textoDoUltimoBalao()).toBe(texto);
  });

  it("mensagem só com botões: sem balão vazio, só os botões", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", "[[Sim]]\n[[Não]]")] });
    await aceitar();
    expect(linhas("atendente")).toHaveLength(0);
    expect(rotulos()).toEqual(["Sim", "Não"]);
  });

  it("anexo com legenda que pede botões: o anexo fica, a legenda sai sem os marcadores", async () => {
    await abrirJanela(SEM_COLETA, {
      eventos: [
        evento("m1", "Gostou?\n[[Sim]]\n[[Não]]", {
          anexo: { tipo: "imagem", url: "https://cdn.example.com/foto.png", nome: "foto.png" },
        }),
      ],
    });
    await aceitar();
    expect(document.querySelector(".msg-atendente img")).not.toBeNull();
    expect(textoDoUltimoBalao()).toBe("Gostou?");
    expect(rotulos()).toEqual(["Sim", "Não"]);
  });

  it("a saudação pede botões: o texto aparece já, os botões só depois do aceite", async () => {
    const b = await abrirJanela({ ...SEM_COLETA, saudacao: "Olá! Sobre o que é?\n[[Orçamento]]\n[[Suporte]]" });
    expect(linhas("atendente")[0]!.textContent).toBe("Olá! Sobre o que é?");
    // Ainda no aviso de privacidade: sem botão de opção, para ninguém conversar sem aceitar.
    expect(grupo()).toBeNull();

    await aceitar();
    expect(rotulos()).toEqual(["Orçamento", "Suporte"]);
    botao("Orçamento").click();
    await esperarTudo();
    expect(corposDeMensagens(b)[0]!.texto).toBe("Orçamento");
    expect(grupo()).toBeNull();
  });

  it("os botões da saudação não aparecem se já chegou uma resposta", async () => {
    await abrirJanela(
      { ...SEM_COLETA, saudacao: "Olá!\n[[Orçamento]]" },
      { eventos: [evento("m1", "Resposta sem opções")] },
    );
    await aceitar();
    expect(grupo()).toBeNull();
  });

  it("o texto fixo da abertura pelo botão também pede botões", async () => {
    await abrirJanela(
      {
        ...SEM_COLETA,
        aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "interno" }],
      },
      {
        abertura: () =>
          json(201, {
            data: {
              status: "aberta",
              mensagem: { id: "a1", texto: "Sou a Ana, de vendas.\n[[Quero um orçamento]]", em: "2026-11-21T10:00:00Z" },
            },
          }),
      },
    );
    await aceitar();
    botao("Vendas").click();
    await esperarTudo();
    expect(textoDoUltimoBalao()).toBe("Sou a Ana, de vendas.");
    expect(rotulos()).toEqual(["Quero um orçamento"]);
  });

  it("as respostas rápidas seguem aparecendo só antes da primeira mensagem", async () => {
    await abrirJanela({ ...SEM_COLETA, respostas_rapidas: ["Quero falar com alguém"] }, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(botao("Quero falar com alguém")).toBeDefined();
    botao("Suporte").click();
    await esperarTudo();
    expect(Array.from(document.querySelectorAll("button")).map((b) => b.textContent)).not.toContain(
      "Quero falar com alguém",
    );
  });

  it("sem tema os botões usam a cor do chat; com tema, a cor secundária", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(botao("Suporte").style.background).toBe("var(--cor)");

    document.body.textContent = "";
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" }, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(botao("Suporte").style.background).toBe("var(--cor-2)");
    expect(botao("Suporte").style.color).toBe("var(--cor-2-texto)");
  });
});

describe("avatar: tamanho normal e grande", () => {
  const AVATAR = "https://cdn.example.com/mascote.gif";

  function avatarDoCabecalho(): HTMLImageElement | null {
    return document.querySelector<HTMLImageElement>(".cabecalho > img");
  }

  it("normal, sem tema: o avatar de sempre (28 px), a saudação em balão e nenhum bloco de boas-vindas", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, saudacao: "Olá!" });
    const avatar = avatarDoCabecalho()!;
    expect(avatar.style.width).toBe("28px");
    expect(avatar.style.height).toBe("28px");
    expect(avatar.getAttribute("alt")).toBe("");
    // Sem tema, a imagem sai como sempre saiu: nenhum atributo a mais.
    expect(avatar.hasAttribute("referrerpolicy")).toBe(false);
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(linhas("atendente").map((l) => l.textContent)).toEqual(["Olá!"]);
  });

  it("grande: o avatar do cabeçalho fica com 56 px, decorativo e sem referrer", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, avatar_tamanho: "grande" });
    const avatar = avatarDoCabecalho()!;
    expect(avatar.style.width).toBe("56px");
    expect(avatar.style.height).toBe("56px");
    expect(avatar.getAttribute("alt")).toBe("");
    expect(avatar.getAttribute("referrerpolicy")).toBe("no-referrer");
  });

  it("grande: bloco de boas-vindas no topo, com avatar de 88 px, título e saudação, no lugar do balão", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      titulo: "Atendimento",
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "Olá! Como posso ajudar?",
    });
    const main = document.getElementById("webchat-mensagens")!;
    const bloco = main.firstElementChild as HTMLElement;
    expect(bloco.className).toBe("boas-vindas");
    const imagem = bloco.querySelector("img")!;
    expect(imagem.getAttribute("src")).toBe(AVATAR);
    expect(imagem.style.width).toBe("88px");
    expect(imagem.style.height).toBe("88px");
    expect(imagem.getAttribute("alt")).toBe("");
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Atendimento");
    expect(bloco.querySelector(".boas-vindas-texto")!.textContent).toBe("Olá! Como posso ajudar?");
    // A saudação não aparece duas vezes.
    expect(linhas("atendente")).toHaveLength(0);
  });

  it("grande: a janela não acrescenta animação ao avatar (um GIF já se move sozinho)", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, avatar_tamanho: "grande", saudacao: "Olá!" });
    for (const img of [avatarDoCabecalho()!, document.querySelector<HTMLImageElement>(".boas-vindas img")!]) {
      expect(img.style.animation).toBe("");
      expect(img.style.transition).toBe("");
    }
  });

  it("grande, sem saudação: o bloco traz avatar e título", async () => {
    await abrirJanela({ ...SEM_COLETA, titulo: "Atendimento", avatar_url: AVATAR, avatar_tamanho: "grande" });
    const bloco = document.querySelector(".boas-vindas")!;
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Atendimento");
    expect(bloco.querySelector(".boas-vindas-texto")).toBeNull();
  });

  it("grande: saudação com marcação entra como texto, e o endereço dela vira link", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "<img src=x onerror=alert(1)> veja https://loja.example.com",
    });
    const texto = document.querySelector(".boas-vindas-texto")!;
    expect(texto.querySelector("img")).toBeNull();
    expect(texto.querySelector("a")!.getAttribute("href")).toBe("https://loja.example.com");
  });

  it("grande: os botões pedidos pela saudação entram depois do aceite, e o marcador não aparece no bloco", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "Sobre o que é?\n[[Orçamento]]\n[[Suporte]]",
    });
    expect(document.querySelector(".boas-vindas-texto")!.textContent).toBe("Sobre o que é?");
    expect(document.querySelector(".opcoes")).toBeNull();
    await aceitar();
    expect(Array.from(document.querySelectorAll(".opcoes button")).map((b) => b.textContent)).toEqual([
      "Orçamento",
      "Suporte",
    ]);
  });

  it("grande: avatar que não carrega sai do bloco, e o título e a saudação ficam", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      titulo: "Atendimento",
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "Olá!",
    });
    const bloco = document.querySelector(".boas-vindas")!;
    bloco.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(bloco.querySelector("img")).toBeNull();
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Atendimento");
    expect(bloco.querySelector(".boas-vindas-texto")!.textContent).toBe("Olá!");
  });

  it("grande sem avatar_url: nada muda (saudação em balão, sem bloco)", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_tamanho: "grande", saudacao: "Olá!" });
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(avatarDoCabecalho()).toBeNull();
    expect(linhas("atendente").map((l) => l.textContent)).toEqual(["Olá!"]);
  });

  it("normal com outro campo de tema: avatar de 40 px no cabeçalho mais alto, sem referrer, e a saudação segue em balão", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, cor_secundaria: "#ff5500", saudacao: "Olá!" });
    const avatar = avatarDoCabecalho()!;
    expect(avatar.style.width).toBe("40px");
    expect(avatar.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(linhas("atendente")).toHaveLength(1);
  });
});

describe("janela moderna: aviso de tema para a bolha e botão de enviar em ícone", () => {
  it("com tema, a janela avisa a bolha com { tipo: tema }, sem dado nenhum", async () => {
    const b = await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" });
    expect(b.pai.postMessage).toHaveBeenCalledWith({ tipo: "tema" }, "*");
  });

  it("sem tema, a janela não manda o aviso", async () => {
    const b = await abrirJanela({ ...SEM_COLETA, cor: "#0b3d91", saudacao: "Olá!" });
    const tipos = b.pai.postMessage.mock.calls.map((c) => (c[0] as { tipo: string }).tipo);
    expect(tipos).not.toContain("tema");
    expect(tipos).toEqual(["pronto", "ajustes"]);
  });

  it("com tema, o botão de enviar em ícone envia a mensagem e tem nome acessível", async () => {
    const b = await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" });
    await aceitar();
    const enviar = document.getElementById("webchat-enviar") as HTMLButtonElement;
    expect(enviar.getAttribute("aria-label")).toBe("Enviar");
    expect(enviar.querySelector("svg")).not.toBeNull();
    (document.getElementById("webchat-texto") as HTMLTextAreaElement).value = "Oi";
    document
      .getElementById("webchat-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await esperarTudo();
    expect(corposDeMensagens(b)[0]!.texto).toBe("Oi");
  });
});

describe("indicador de digitação (mostrar_digitando)", () => {
  const LIGADO = { ...SEM_COLETA, mostrar_digitando: true } as const;
  const PRAZO_MS = 20_000;

  function indicador(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".msg-digitando");
  }

  /** Roda o prazo do indicador (o `agendar` da janela é capturado pela bancada). */
  function vencerPrazo(b: Bancada, qual = 0): void {
    const prazos = b.agendados.filter((a) => a.ms === PRAZO_MS);
    if (!prazos[qual]) throw new Error("prazo do indicador não agendado");
    prazos[qual]!.fn();
  }

  afterEach(() => {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).animate;
  });

  it("desligado (padrão): enviar não mostra indicador nenhum", async () => {
    const b = await abrirJanela(SEM_COLETA);
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()).toBeNull();
    expect(b.agendados.filter((a) => a.ms === PRAZO_MS)).toHaveLength(0);
  });

  it("ligado e com atendimento aberto: depois do envio aparecem três pontos, por último na conversa", async () => {
    await abrirJanela(LIGADO);
    await aceitar();
    expect(indicador()).toBeNull();
    await digitarEEnviar("Oi");

    const linha = indicador()!;
    expect(linha.querySelectorAll(".msg-digitando-ponto")).toHaveLength(3);
    expect(document.getElementById("webchat-mensagens")!.lastElementChild).toBe(linha);
  });

  it("é anunciado sem interromper: aria-live educado, texto para o leitor de tela e pontos decorativos", async () => {
    await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");

    const linha = indicador()!;
    expect(linha.getAttribute("aria-live")).toBe("polite");
    expect(linha.querySelector(".msg-digitando-texto")!.textContent).toBe("Digitando…");
    for (const ponto of Array.from(linha.querySelectorAll(".msg-digitando-ponto"))) {
      expect(ponto.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("some quando chega a próxima resposta", async () => {
    const b = await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()).not.toBeNull();

    b.proximosEventos([evento("m1", "Olá! Em que posso ajudar?")]);
    await reabrirFluxo(b);
    expect(indicador()).toBeNull();
    expect(linhas("atendente").pop()!.textContent).toContain("Olá! Em que posso ajudar?");
  });

  it("some sozinho depois de 20 s sem resposta", async () => {
    const b = await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    expect(b.agendados.filter((a) => a.ms === PRAZO_MS)).toHaveLength(1);
    vencerPrazo(b);
    expect(indicador()).toBeNull();
  });

  it("o prazo de um envio antigo não tira o indicador de um envio mais novo", async () => {
    const b = await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    b.proximosEventos([evento("m1", "Resposta")]);
    await reabrirFluxo(b);
    await digitarEEnviar("Mais uma coisa");
    const novo = indicador();
    expect(novo).not.toBeNull();

    vencerPrazo(b, 0); // o prazo do primeiro envio
    expect(indicador()).toBe(novo);
    vencerPrazo(b, 1); // o do segundo
    expect(indicador()).toBeNull();
  });

  it.each([
    ["fora do horário", { estado: "fechado", abre_em: null, aviso: null }],
    ["sem agente", { estado: "sem_agente", abre_em: null, aviso: null }],
  ])("%s: não promete resposta, não mostra indicador", async (_nome, atendimento) => {
    await abrirJanela(LIGADO, { atendimento });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()).toBeNull();
  });

  it("envio recusado não mostra indicador", async () => {
    await abrirJanela(LIGADO, { mensagens: () => json(500, { error: { code: "internal_error", message: "x" } }) });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()).toBeNull();
  });

  it("anima os três pontos quando o visitante não pediu menos movimento", async () => {
    const animar = vi.fn();
    (HTMLElement.prototype as unknown as Record<string, unknown>).animate = animar;
    await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    expect(animar).toHaveBeenCalledTimes(3);
  });

  it("com reduzir movimento, os pontos ficam parados", async () => {
    const animar = vi.fn();
    (HTMLElement.prototype as unknown as Record<string, unknown>).animate = animar;
    (window as unknown as Record<string, unknown>).matchMedia = (consulta: string) => ({
      matches: consulta.includes("prefers-reduced-motion"),
    });
    await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()!.querySelectorAll(".msg-digitando-ponto")).toHaveLength(3);
    expect(animar).not.toHaveBeenCalled();
  });

  it("com tema, o indicador usa o balão do tema", async () => {
    await abrirJanela({ ...LIGADO, cor_secundaria: "#ff5500" });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(indicador()!.style.background).toBe("rgb(255, 255, 255)");
    expect(indicador()!.style.boxShadow).not.toBe("");
  });

  it("os botões de opção da resposta ficam abaixo do indicador do envio seguinte", async () => {
    const b = await abrirJanela(LIGADO, { eventos: [evento("m1", "Qual?\n[[A]]\n[[B]]")] });
    await aceitar();
    await digitarEEnviar("Outra coisa");
    // Digitar tira os botões; o indicador é o último.
    expect(document.querySelector(".opcoes")).toBeNull();
    expect(document.getElementById("webchat-mensagens")!.lastElementChild).toBe(indicador());
    b.proximosEventos([evento("m2", "E agora?\n[[Sim]]")]);
    await reabrirFluxo(b);
    expect(indicador()).toBeNull();
    expect(document.getElementById("webchat-mensagens")!.lastElementChild!.className).toBe("opcoes");
  });
});

describe("botões de opção: casos de borda (indisponível, envio em voo, recarga, foco, direção)", () => {
  const COM_OPCOES = "Qual assunto?\n[[Orçamento]]\n[[Suporte]]";

  function botoesDeOpcao(): HTMLButtonElement[] {
    return Array.from(document.querySelectorAll<HTMLButtonElement>(".opcoes button"));
  }

  /** Um envio que fica em voo até o teste soltar. */
  function envioControlado() {
    let soltar: (resposta: unknown) => void = () => undefined;
    const pendente = new Promise((resolver) => {
      soltar = resolver;
    });
    return { pendente, soltar };
  }

  it("chat indisponível (401 no fluxo) tira os botões de opção", async () => {
    const b = await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(botoesDeOpcao()).toHaveLength(2);

    b.proximaRespostaDoFluxo(json(401, { error: { code: "unauthenticated", message: "x" } }));
    await reabrirFluxo(b);

    expect(document.body.textContent).toContain("Chat indisponível");
    expect(document.querySelector(".opcoes")).toBeNull();
  });

  it("chat indisponível por 404 no envio também não deixa botão para trás", async () => {
    const envio = envioControlado();
    const b = await abrirJanela(SEM_COLETA, { mensagens: () => envio.pendente });
    await aceitar();
    await digitarEEnviar("Oi");
    // A resposta com opções chega com o envio ainda em voo.
    b.proximosEventos([evento("m1", COM_OPCOES)]);
    await reabrirFluxo(b);
    expect(botoesDeOpcao()).toHaveLength(2);

    envio.soltar(json(404, { error: { code: "not_found", message: "Not found." } }));
    await esperarTudo();
    expect(document.body.textContent).toContain("Chat indisponível");
    expect(document.querySelector(".opcoes")).toBeNull();
  });

  it("com um envio em voo os botões ficam desabilitados: o clique não some sem efeito", async () => {
    const envio = envioControlado();
    const b = await abrirJanela(SEM_COLETA, {
      mensagens: (corpo) => (corpo.texto === "Oi" ? envio.pendente : json(201, { data: { mensagem_id: corpo.mensagem_id } })),
    });
    await aceitar();
    await digitarEEnviar("Oi");
    b.proximosEventos([evento("m1", COM_OPCOES)]);
    await reabrirFluxo(b);

    // Em voo: travados à vista.
    expect(botoesDeOpcao().map((x) => x.disabled)).toEqual([true, true]);
    botao("Suporte").click();
    await esperarTudo();
    // Nada foi enviado pelo clique, e os botões continuam na tela.
    expect(corposDeMensagens(b).map((c) => c.texto)).toEqual(["Oi"]);
    expect(botoesDeOpcao().map((x) => x.textContent)).toEqual(["Orçamento", "Suporte"]);

    // O envio termina: os botões soltam, e o clique agora envia.
    envio.soltar(json(201, { data: { mensagem_id: "x", status: "queued" } }));
    await esperarTudo();
    expect(botoesDeOpcao().map((x) => x.disabled)).toEqual([false, false]);
    botao("Suporte").click();
    await esperarTudo();
    expect(corposDeMensagens(b).map((c) => c.texto)).toEqual(["Oi", "Suporte"]);
    expect(document.querySelector(".opcoes")).toBeNull();
  });

  it("clique duplo no mesmo botão envia uma vez só", async () => {
    const b = await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    const suporte = botao("Suporte");
    suporte.click();
    suporte.click();
    await esperarTudo();
    expect(corposDeMensagens(b).map((c) => c.texto)).toEqual(["Suporte"]);
  });

  it("depois do clique o foco vai para o campo de texto", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    const suporte = botao("Suporte");
    suporte.focus();
    suporte.click();
    await esperarTudo();
    expect(document.activeElement).toBe(document.getElementById("webchat-texto"));
  });

  it("os botões da saudação não reaparecem na recarga de quem já começou a conversa", async () => {
    const guardado = new Map<string, string>([
      ["webchat:wck_teste", "T0"],
      ["webchat:wck_teste:iniciada", "1"],
    ]);
    await abrirJanela(
      { ...SEM_COLETA, saudacao: "Olá! Sobre o que é?\n[[Orçamento]]\n[[Suporte]]" },
      {
        extras: {
          armazenamento: {
            getItem: (k: string) => guardado.get(k) ?? null,
            setItem: (k: string, v: string) => {
              guardado.set(k, v);
            },
            removeItem: (k: string) => {
              guardado.delete(k);
            },
          },
        },
      },
    );
    // Quem volta com a marca "iniciada" cai direto na conversa, sem aviso nem coleta.
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
    // O texto da saudação aparece (sem os marcadores), mas os botões não voltam.
    expect(linhas("atendente")[0]!.textContent).toBe("Olá! Sobre o que é?");
    expect(document.querySelector(".opcoes")).toBeNull();
  });

  it("os botões da saudação aparecem para quem ainda não começou, mesmo com token guardado", async () => {
    // Token sem a marca "iniciada": o aviso é pedido de novo, e a escolha ainda não foi feita.
    const guardado = new Map<string, string>([["webchat:wck_teste", "T0"]]);
    await abrirJanela(
      { ...SEM_COLETA, saudacao: "Olá!\n[[Orçamento]]" },
      {
        extras: {
          armazenamento: {
            getItem: (k: string) => guardado.get(k) ?? null,
            setItem: (k: string, v: string) => {
              guardado.set(k, v);
            },
            removeItem: (k: string) => {
              guardado.delete(k);
            },
          },
        },
      },
    );
    await aceitar();
    expect(botoesDeOpcao().map((x) => x.textContent)).toEqual(["Orçamento"]);
  });

  it("rótulo com inversão de direção (U+202E) não vira botão: a mensagem aparece como veio", async () => {
    const texto = "Escolha\n[[Sim ‮oãn]]";
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", texto)] });
    await aceitar();
    expect(document.querySelector(".opcoes")).toBeNull();
    expect(linhas("atendente")[0]!.querySelector(".msg-texto")!.textContent).toBe(texto);
  });
});

describe("indicador de digitação: some em qualquer evento do fluxo", () => {
  const LIGADO = { ...SEM_COLETA, mostrar_digitando: true } as const;

  it.each([
    ["um evento de outro tipo (mudança de atendimento, por exemplo)", "event: atendimento\ndata: {\"estado\":\"fechado\"}\n\n"],
    ["um evento sem nome", "data: {\"qualquer\":1}\n\n"],
    ["uma mensagem que a janela já tinha mostrado", evento("m0", "Repetida")],
    ["uma mensagem com corpo que não lê", "event: mensagem\ndata: {nao-e-json\n\n"],
  ])("%s tira os três pontos", async (_nome, pedaco) => {
    const b = await abrirJanela(LIGADO, { eventos: [evento("m0", "Repetida")] });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(document.querySelector(".msg-digitando")).not.toBeNull();

    b.proximosEventos([pedaco]);
    await reabrirFluxo(b);
    expect(document.querySelector(".msg-digitando")).toBeNull();
  });

  it("comentário do fluxo (o `: conectado` de toda abertura) NÃO tira o indicador", async () => {
    const b = await abrirJanela(LIGADO);
    await aceitar();
    await digitarEEnviar("Oi");
    b.proximosEventos([": conectado\n\n: modo=push\n\n"]);
    await reabrirFluxo(b);
    expect(document.querySelector(".msg-digitando")).not.toBeNull();
  });
});
