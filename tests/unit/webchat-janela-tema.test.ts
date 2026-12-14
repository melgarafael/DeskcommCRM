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
  /** Os nomes dos ícones de atalho que o script sabe desenhar. */
  ICONES_DE_ATALHO: string[];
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
  /** O que a rota de histórico devolve a quem volta: a lista de mensagens, ou uma resposta pronta. */
  historico?: unknown[] | { status: number } | Promise<unknown>;
  /** Troca o JSON de `#webchat-config` antes de a janela iniciar (uma página adulterada). */
  configAdulterada?: (bruta: string) => string;
}

/** Os campos que moram em `metadata.webchat_tema`, a chave irmã da configuração. */
const CAMPOS_DO_TEMA = [
  "bolha",
  "cor_secundaria",
  "fonte",
  "mostrar_online",
  "avatar_tamanho",
  "mostrar_digitando",
  "subtitulo",
  "boas_vindas_titulo",
  "placeholder",
  "atalhos",
  "aceite_ao_enviar",
] as const;

/**
 * Os casos escrevem configuração e tema num objeto só. Aqui eles são separados como o banco
 * guarda (`webchat` e `webchat_tema`), e é assim que chegam a `montarJanela`.
 */
/**
 * Configuração e tema juntos, como os casos escrevem. Os atalhos aceitam lista só de leitura
 * (os casos usam `as const`) e ícone como texto (há caso com ícone que o schema recusaria).
 */
type Tudo = ConfiguracaoDoChat &
  Omit<TemaDoChat, "atalhos"> & {
    atalhos?: ReadonlyArray<{ rotulo: string; icone: string; secundario?: boolean; descricao?: string; resposta?: string }>;
  };

function separar(tudo: Tudo): { config: ConfiguracaoDoChat; tema: TemaDoChat } {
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

async function abrirJanela(tudo: Tudo, opcoes: Opcoes = {}): Promise<Bancada> {
  montarDom(
    montarJanela({
      chave: "wck_teste",
      marca: MARCA,
      ...separar(tudo),
      controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: null },
      origens: [],
    }).html,
  );
  if (opcoes.configAdulterada) {
    const no = document.getElementById("webchat-config")!;
    no.textContent = opcoes.configAdulterada(no.textContent ?? "");
  }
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
    if (url.endsWith("/historico")) {
      const h = opcoes.historico ?? [];
      return Promise.resolve(Array.isArray(h) ? json(200, { data: { mensagens: h } }) : h);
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

/** O prazo que a janela dá ao histórico de quem volta (o mesmo valor do script). */
const PRAZO_DO_HISTORICO_MS = 4000;

/** Reabre o fluxo de respostas (a janela agenda a reabertura quando o fluxo fecha). */
async function reabrirFluxo(b: Bancada): Promise<void> {
  // O prazo do histórico de quem volta também fica agendado; ele não é reabertura.
  const indice = b.agendados.findIndex((a) => a.ms !== PRAZO_DO_HISTORICO_MS);
  const proximo = indice < 0 ? undefined : b.agendados.splice(indice, 1)[0];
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

describe("balões e botões: com tema, o desenho é da folha", () => {
  const TEMA = { ...SEM_COLETA, cor: "#0b3d91", cor_secundaria: "#ff5500" } as const;

  it("o balão do visitante vai numa fila à direita, sem estilo embutido: a cor e os cantos são da folha", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    await digitarEEnviar("Oi");

    const visitante = linhas("visitante")[0]!;
    expect(visitante.getAttribute("style")).toBeNull();
    expect(visitante.parentElement!.className).toBe("fila fila-visitante");
    expect(visitante.parentElement!.querySelector(".mini")).toBeNull();
    expect(visitante.querySelector(".msg-texto")!.getAttribute("style")).toBeNull();
  });

  it("o balão do atendente (resposta e saudação) vai numa fila à esquerda, sem estilo embutido", async () => {
    await abrirJanela({ ...TEMA, saudacao: "Olá!" }, { eventos: [evento("m1", "Resposta")] });
    await aceitar();

    const atendentes = linhas("atendente");
    expect(atendentes.map((l) => l.querySelector(".msg-texto")?.textContent)).toEqual(["Olá!", "Resposta"]);
    for (const atendente of atendentes) {
      expect(atendente.getAttribute("style")).toBeNull();
      expect(atendente.parentElement!.className).toBe("fila fila-atendente");
    }
  });

  it("com avatar, cada balão do atendimento leva o avatar pequeno ao lado, decorativo e sem referrer", async () => {
    await abrirJanela(
      { ...TEMA, avatar_url: "https://cdn.example.com/a.png" },
      { eventos: [evento("m1", "Resposta")] },
    );
    await aceitar();
    await digitarEEnviar("Oi");

    const mini = linhas("atendente")[0]!.parentElement!.querySelector(".mini")!;
    expect(mini.getAttribute("aria-hidden")).toBe("true");
    const imagem = mini.querySelector("img")!;
    expect(imagem.getAttribute("src")).toBe("https://cdn.example.com/a.png");
    expect(imagem.getAttribute("alt")).toBe("");
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    // O balão do visitante não leva avatar.
    expect(linhas("visitante")[0]!.parentElement!.querySelector(".mini")).toBeNull();
  });

  it("sem avatar, o balão do atendimento vai sem avatar pequeno", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "Resposta")] });
    await aceitar();
    expect(document.querySelector(".mini")).toBeNull();
  });

  it("o estado do envio some quando a mensagem foi enviada, e aparece quando falha", async () => {
    await abrirJanela(TEMA, { mensagens: () => json(500, { error: { code: "internal_error", message: "x" } }) });
    await aceitar();
    await digitarEEnviar("Oi");
    const estado = linhas("visitante")[0]!.querySelector(".msg-estado") as HTMLElement;
    expect(estado.textContent).toContain("tentar de novo");
    expect(estado.style.display).toBe("block");

    document.body.textContent = "";
    await abrirJanela(TEMA);
    await aceitar();
    await digitarEEnviar("Oi");
    expect((linhas("visitante")[0]!.querySelector(".msg-estado") as HTMLElement).style.display).toBe("none");
  });

  it("as respostas rápidas e os botões de abertura viram pílulas do tema, sem estilo embutido", async () => {
    await abrirJanela({ ...TEMA, respostas_rapidas: ["Sim"] });
    await aceitar();
    expect(botao("Sim").className).toBe("opcao");
    expect(botao("Sim").getAttribute("style")).toBeNull();

    document.body.textContent = "";
    await abrirJanela({
      ...TEMA,
      aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
    });
    await aceitar();
    expect(botao("Vendas").className).toBe("opcao");
    expect(botao("Vendas").getAttribute("style")).toBeNull();
  });

  it("tema sem cor secundária (só a fonte) também põe os balões na fila", async () => {
    await abrirJanela({ ...SEM_COLETA, fonte: "sora" });
    await aceitar();
    await digitarEEnviar("Oi");
    expect(linhas("visitante")[0]!.parentElement!.className).toBe("fila fila-visitante");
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

  it("com tema, o link do meio da frase fica sem estilo embutido", async () => {
    await abrirJanela(
      { ...SEM_COLETA, cor_secundaria: "#ff5500" },
      { eventos: [evento("m1", "Veja https://loja.example.com hoje")] },
    );
    await aceitar();
    // Endereço no meio do texto (aqui, com mais texto na linha) segue link comum; a cor é da folha.
    const link = paragrafoCom("Veja https://loja.example.com hoje").querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://loja.example.com");
    expect(link.getAttribute("style")).toBeNull();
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

  it("sem tema os botões usam a cor do chat; com tema, são pílulas da folha", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    expect(botao("Suporte").style.background).toBe("var(--cor)");

    document.body.textContent = "";
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" }, { eventos: [evento("m1", COM_OPCOES)] });
    await aceitar();
    // Com tema: pílula da folha, sem estilo embutido, alinhada ao balão.
    expect(botao("Suporte").className).toBe("opcao");
    expect(botao("Suporte").getAttribute("style")).toBeNull();
    expect(document.querySelector(".opcoes")!.getAttribute("style")).toBeNull();
  });
});

describe("avatar e boas-vindas", () => {
  const AVATAR = "https://cdn.example.com/mascote.gif";

  it("sem tema: o avatar de sempre (28 px, sem atributo a mais), a saudação em balão e nenhum bloco de boas-vindas", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, saudacao: "Olá!" });
    const avatar = document.querySelector<HTMLImageElement>(".cabecalho > img")!;
    expect(avatar.style.width).toBe("28px");
    expect(avatar.style.height).toBe("28px");
    expect(avatar.getAttribute("alt")).toBe("");
    expect(avatar.hasAttribute("referrerpolicy")).toBe(false);
    expect(document.querySelector(".avatar")).toBeNull();
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(linhas("atendente").map((l) => l.textContent)).toEqual(["Olá!"]);
  });

  it("com tema e avatar normal: círculo com anel no cabeçalho, imagem decorativa e sem referrer", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, cor_secundaria: "#ff5500", saudacao: "Olá!" });
    const avatar = document.querySelector<HTMLElement>(".cabecalho > .avatar")!;
    expect(avatar.className).toBe("avatar");
    const imagem = avatar.querySelector("img")!;
    expect(imagem.getAttribute("src")).toBe(AVATAR);
    expect(imagem.getAttribute("alt")).toBe("");
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(imagem.getAttribute("style")).toBeNull();
    // Sem avatar grande, atalhos nem título próprio: a saudação segue em balão.
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(linhas("atendente")).toHaveLength(1);
  });

  it("avatar grande: o do cabeçalho ganha a classe do tamanho grande (a imagem sai do círculo pela folha)", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, avatar_tamanho: "grande" });
    expect(document.querySelector(".cabecalho > .avatar")!.className).toBe("avatar avatar-grande");
  });

  it("mostrar_online com avatar: o ponto vai SOBRE o avatar, e some fora do horário", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, mostrar_online: true });
    const ponto = document.querySelector<HTMLElement>(".cabecalho .avatar .online")!;
    expect(ponto.getAttribute("aria-hidden")).toBe("true");
    expect(ponto.style.display).toBe("");
    // O ponto não se repete ao lado do texto.
    expect(document.querySelectorAll(".cabecalho .online")).toHaveLength(1);

    document.body.textContent = "";
    await abrirJanela(
      { ...SEM_COLETA, avatar_url: AVATAR, mostrar_online: true, subtitulo: "Atendimento" },
      { atendimento: { estado: "fechado", abre_em: null, aviso: null } },
    );
    expect(document.querySelector<HTMLElement>(".cabecalho .avatar .online")!.style.display).toBe("none");
    // O subtítulo escrito por quem configurou fica.
    expect(document.querySelector<HTMLElement>(".cabecalho .status")!.style.display).toBe("");
  });

  it("avatar grande: bloco de boas-vindas no topo, com o círculo do avatar, o título e a saudação, no lugar do balão", async () => {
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
    const imagem = bloco.querySelector(".grande img")!;
    expect(imagem.getAttribute("src")).toBe(AVATAR);
    expect(imagem.getAttribute("alt")).toBe("");
    expect(imagem.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Atendimento");
    expect(bloco.querySelector(".boas-vindas-texto")!.textContent).toBe("Olá! Como posso ajudar?");
    // A saudação não aparece duas vezes.
    expect(linhas("atendente")).toHaveLength(0);
  });

  it("título das boas-vindas: o próprio vence o título do chat, e basta ele para o bloco existir", async () => {
    await abrirJanela({ ...SEM_COLETA, titulo: "Lia", boas_vindas_titulo: "Olá! Eu sou a Lia", saudacao: "Em que posso ajudar?" });
    const bloco = document.querySelector(".boas-vindas")!;
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Olá! Eu sou a Lia");
    expect(bloco.querySelector(".boas-vindas-texto")!.textContent).toBe("Em que posso ajudar?");
    // Sem avatar grande, o bloco vai sem o círculo.
    expect(bloco.querySelector(".grande")).toBeNull();
    expect(linhas("atendente")).toHaveLength(0);
  });

  it("título das boas-vindas com marcação entra como texto", async () => {
    await abrirJanela({ ...SEM_COLETA, boas_vindas_titulo: "<img src=x onerror=alert(1)>" });
    const titulo = document.querySelector(".boas-vindas-titulo")!;
    expect(titulo.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(titulo.children.length).toBe(0);
  });

  it("a janela não acrescenta animação ao avatar (um GIF já se move sozinho)", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_url: AVATAR, avatar_tamanho: "grande", saudacao: "Olá!" });
    for (const img of Array.from(document.querySelectorAll<HTMLImageElement>(".avatar img, .boas-vindas img"))) {
      expect(img.style.animation).toBe("");
      expect(img.style.transition).toBe("");
    }
  });

  it("saudação do bloco: marcação entra como texto, e o endereço vira link sem estilo embutido", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "<img src=x onerror=alert(1)> veja https://loja.example.com",
    });
    const texto = document.querySelector(".boas-vindas-texto")!;
    expect(texto.querySelector("img")).toBeNull();
    const link = texto.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("https://loja.example.com");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(link.getAttribute("style")).toBeNull();
  });

  it("os botões pedidos pela saudação entram depois do aceite, e o marcador não aparece no bloco", async () => {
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

  it("avatar grande que não carrega: o círculo sai do bloco, e o título e a saudação ficam", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      titulo: "Atendimento",
      avatar_url: AVATAR,
      avatar_tamanho: "grande",
      saudacao: "Olá!",
    });
    const bloco = document.querySelector(".boas-vindas")!;
    bloco.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(bloco.querySelector(".grande")).toBeNull();
    expect(bloco.querySelector(".boas-vindas-titulo")!.textContent).toBe("Atendimento");
    expect(bloco.querySelector(".boas-vindas-texto")!.textContent).toBe("Olá!");
  });

  it("avatar grande sem avatar_url: nada muda (saudação em balão, sem bloco, sem tema)", async () => {
    await abrirJanela({ ...SEM_COLETA, avatar_tamanho: "grande", saudacao: "Olá!" });
    expect(document.querySelector(".boas-vindas")).toBeNull();
    expect(document.querySelector(".avatar")).toBeNull();
    expect(linhas("atendente").map((l) => l.textContent)).toEqual(["Olá!"]);
    expect(linhas("atendente")[0]!.parentElement!.id).toBe("webchat-mensagens");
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
  const PRAZO_MS = 45_000;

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

  it("some sozinho depois de 45 s sem resposta", async () => {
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

  it("com tema, o indicador é um balão da folha, na fila do atendimento", async () => {
    await abrirJanela({ ...LIGADO, cor_secundaria: "#ff5500" });
    await aceitar();
    await digitarEEnviar("Oi");
    const linha = indicador()!;
    expect(linha.getAttribute("style")).toBeNull();
    expect(linha.parentElement!.className).toBe("fila fila-atendente");
    for (const ponto of Array.from(linha.querySelectorAll(".msg-digitando-ponto"))) {
      expect(ponto.getAttribute("style")).toBeNull();
    }
  });

  it("com tema e avatar, o indicador vem com o avatar pequeno ao lado e some inteiro com a resposta", async () => {
    const b = await abrirJanela({ ...LIGADO, cor_secundaria: "#ff5500", avatar_url: "https://cdn.example.com/a.png" });
    await aceitar();
    await digitarEEnviar("Oi");
    const fila = indicador()!.parentElement!;
    expect(fila.querySelector(".mini")).not.toBeNull();
    expect(document.getElementById("webchat-mensagens")!.lastElementChild).toBe(fila);

    b.proximosEventos([evento("m1", "Resposta")]);
    await reabrirFluxo(b);
    expect(indicador()).toBeNull();
    expect(fila.isConnected).toBe(false);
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
        historico: [{ id: "h1", de: "visitante", texto: "Orçamento", em: "2026-11-21T10:00:00Z" }],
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

  it("a mensagem que a janela já tinha mostrado NÃO tira os três pontos nem aparece de novo", async () => {
    // O fluxo repete, a cada reabertura, o que foi entregue há pouco (é como a resposta chega a
    // todas as abas do visitante). Quem acabou de perguntar continua vendo que a resposta vem.
    const b = await abrirJanela(LIGADO, { eventos: [evento("m0", "Repetida")] });
    await aceitar();
    await digitarEEnviar("Oi");
    const antes = linhas("atendente").length;
    expect(document.querySelector(".msg-digitando")).not.toBeNull();

    b.proximosEventos([evento("m0", "Repetida")]);
    await reabrirFluxo(b);
    expect(document.querySelector(".msg-digitando")).not.toBeNull();
    expect(linhas("atendente")).toHaveLength(antes);

    // A resposta de verdade, depois da repetida no mesmo fluxo, tira o indicador e aparece.
    // (O prazo do próprio indicador também está agendado: sai da fila para a reabertura ser a
    // próxima, e o indicador sumir pela resposta, não pelo prazo.)
    const prazo = b.agendados.findIndex((a) => a.ms === 45_000);
    expect(prazo).toBeGreaterThanOrEqual(0);
    b.agendados.splice(prazo, 1);
    b.proximosEventos([evento("m0", "Repetida") + evento("m1", "Agora sim")]);
    await reabrirFluxo(b);
    expect(document.querySelector(".msg-digitando")).toBeNull();
    expect(linhas("atendente").pop()!.textContent).toContain("Agora sim");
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

/** Um armazenamento em memória, para o teste ver o que a janela guarda e apaga. */
function memoria(inicial: Record<string, string> = {}) {
  const mapa = new Map<string, string>(Object.entries(inicial));
  return {
    mapa,
    getItem: (k: string) => mapa.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mapa.set(k, v);
    },
    removeItem: (k: string) => {
      mapa.delete(k);
    },
  };
}

describe("cabeçalho do tema: título, subtítulo e os dois botões", () => {
  const TEMA = { ...SEM_COLETA, titulo: "Lia", subtitulo: "Atendimento · resposta em minutos" } as const;

  function acao(nome: string): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(`.cabecalho .acoes button[aria-label="${nome}"]`);
  }

  it("mostra o título e o subtítulo, e não o nome da marca", async () => {
    await abrirJanela(TEMA);
    const cabecalho = document.querySelector(".cabecalho")!;
    expect(cabecalho.querySelector(".marca strong")!.textContent).toBe("Lia");
    expect(cabecalho.querySelector(".status")!.textContent).toBe("Atendimento · resposta em minutos");
    expect(cabecalho.textContent).not.toContain("Loja Exemplo");
  });

  it("o aviso de privacidade segue com o nome do controlador, e não com o título do chat", async () => {
    await abrirJanela(TEMA);
    const aviso = document.querySelector(".aviso")!;
    expect(aviso.textContent).toContain("Loja Exemplo Ltda");
    expect(aviso.textContent).not.toContain("Lia");
  });

  it("sem tema, o cabeçalho tem só o × de sempre, sem os botões do tema", async () => {
    await abrirJanela({ ...SEM_COLETA, titulo: "Lia" });
    expect(document.querySelector(".acoes")).toBeNull();
    expect(document.querySelector('button[aria-label="Fechar chat"]')!.textContent).toBe("×");
    expect(document.querySelector(".cabecalho .marca strong")!.textContent).toBe("Loja Exemplo");
  });

  it("os dois botões são botões de verdade, com nome, e o ícone é SVG decorativo feito por nó", async () => {
    await abrirJanela(TEMA);
    for (const nome of ["Recomeçar a conversa", "Minimizar o chat"]) {
      const botaoDeAcao = acao(nome)!;
      expect(botaoDeAcao.tagName).toBe("BUTTON");
      expect(botaoDeAcao.getAttribute("type")).toBe("button");
      const svg = botaoDeAcao.querySelector("svg")!;
      expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.querySelector("path")!.namespaceURI).toBe("http://www.w3.org/2000/svg");
    }
    expect(document.querySelector('button[aria-label="Fechar chat"]')).toBeNull();
  });

  it("minimizar avisa a bolha para fechar; Esc também", async () => {
    const b = await abrirJanela(TEMA);
    acao("Minimizar o chat")!.click();
    expect(b.pai.postMessage).toHaveBeenCalledWith({ tipo: "fechar" }, "*");
    b.pai.postMessage.mockClear();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(b.pai.postMessage).toHaveBeenCalledWith({ tipo: "fechar" }, "*");
  });

  it("aberta direto, sem página em volta, a janela não mostra o botão de minimizar", async () => {
    // Na página `/chat/<chave>` aberta numa aba, o pai da janela é ela mesma.
    await abrirJanela(TEMA, { extras: { pai: window } });
    expect(acao("Minimizar o chat")).toBeNull();
    expect(acao("Recomeçar a conversa")).not.toBeNull();
  });

  it("recomeçar pede confirmação na própria janela, sem diálogo do navegador, e cancelar não apaga nada", async () => {
    const confirmar = vi.spyOn(window, "confirm");
    const recarregar = vi.fn();
    const armazenamento = memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" });
    await abrirJanela(TEMA, { extras: { recarregar, armazenamento } });

    acao("Recomeçar a conversa")!.click();
    const barra = document.querySelector<HTMLElement>(".confirmar")!;
    expect(barra.getAttribute("role")).toBe("group");
    expect(barra.textContent).toContain("Recomeçar a conversa?");
    // O foco vai para o Cancelar: Enter por engano não apaga a conversa.
    expect(document.activeElement).toBe(botao("Cancelar"));
    expect(confirmar).not.toHaveBeenCalled();

    botao("Cancelar").click();
    expect(document.querySelector(".confirmar")).toBeNull();
    expect(recarregar).not.toHaveBeenCalled();
    expect(armazenamento.mapa.has("webchat:wck_teste:iniciada")).toBe(true);
    expect(document.activeElement).toBe(acao("Recomeçar a conversa"));
    confirmar.mockRestore();
  });

  it("confirmar o recomeço apaga o token e a marca de iniciada e recarrega a janela", async () => {
    const recarregar = vi.fn();
    const armazenamento = memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" });
    await abrirJanela(TEMA, { extras: { recarregar, armazenamento } });
    // A sessão devolveu um token novo, que a janela guardou.
    expect(armazenamento.mapa.get("webchat:wck_teste")).toBe("T1");

    acao("Recomeçar a conversa")!.click();
    botao("Recomeçar").click();

    expect(armazenamento.mapa.has("webchat:wck_teste")).toBe(false);
    expect(armazenamento.mapa.has("webchat:wck_teste:iniciada")).toBe(false);
    expect(recarregar).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".confirmar")).toBeNull();
  });

  it("com a pergunta aberta, Esc responde a ela (cancela) e não fecha a janela; o botão alterna", async () => {
    const recarregar = vi.fn();
    const b = await abrirJanela(TEMA, { extras: { recarregar } });
    acao("Recomeçar a conversa")!.click();
    b.pai.postMessage.mockClear();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".confirmar")).toBeNull();
    expect(b.pai.postMessage).not.toHaveBeenCalled();
    expect(recarregar).not.toHaveBeenCalled();

    acao("Recomeçar a conversa")!.click();
    acao("Recomeçar a conversa")!.click();
    expect(document.querySelector(".confirmar")).toBeNull();
  });

  it("depois de recomeçar, a janela nova é a de um visitante novo: boas-vindas e atalhos de novo", async () => {
    const armazenamento = memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" });
    const comAtalhos = { ...TEMA, atalhos: [{ rotulo: "Quero um orçamento", icone: "obra" }] } as const;
    await abrirJanela(comAtalhos, {
      extras: { recarregar: vi.fn(), armazenamento },
      historico: [{ id: "h1", de: "visitante", texto: "Oi", em: "2026-11-21T10:00:00Z" }],
    });
    // Quem já começou a conversa (e a tem na tela) não vê os atalhos.
    expect(document.querySelector(".atalhos")).toBeNull();

    acao("Recomeçar a conversa")!.click();
    botao("Recomeçar").click();
    // A recarga, com o armazenamento que o recomeço deixou.
    document.body.textContent = "";
    await abrirJanela(comAtalhos, { extras: { armazenamento } });
    await aceitar();
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
  });
});

describe("atalhos da boas-vindas", () => {
  const ATALHOS = [
    { rotulo: "Quero um orçamento", icone: "obra" },
    { rotulo: "Onde comprar", icone: "local" },
    { rotulo: "Falar com uma pessoa", icone: "telefone", secundario: true },
  ] as const;
  const TEMA = { ...SEM_COLETA, saudacao: "Escolha um atalho:", atalhos: ATALHOS } as const;

  function grupo(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".atalhos");
  }

  it("o script sabe desenhar exatamente os ícones que o schema aceita", async () => {
    const { ICONES_DE_ATALHO } = await import("@/lib/channels/webchat/icones-de-atalho");
    expect([...modulo.ICONES_DE_ATALHO].sort()).toEqual([...ICONES_DE_ATALHO].sort());
  });

  it("aparecem logo abaixo das boas-vindas, depois do aceite, num grupo com nome", async () => {
    await abrirJanela(TEMA);
    // Antes do aceite: a boas-vindas já aparece, os atalhos ainda não (ninguém conversa sem aceitar).
    expect(document.querySelector(".boas-vindas-texto")!.textContent).toBe("Escolha um atalho:");
    expect(grupo()).toBeNull();

    await aceitar();
    expect(grupo()!.getAttribute("role")).toBe("group");
    expect(grupo()!.getAttribute("aria-label")).toBe("Atalhos");
    expect(grupo()!.previousElementSibling!.className).toBe("boas-vindas");
    expect(Array.from(grupo()!.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Quero um orçamento",
      "Onde comprar",
      "Falar com uma pessoa",
    ]);
  });

  it("cada atalho é um botão com o ícone em SVG decorativo e o rótulo como texto; o secundário vai sem ícone", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    const [primeiro, , secundario] = Array.from(grupo()!.querySelectorAll("button"));
    expect(primeiro!.getAttribute("type")).toBe("button");
    expect(primeiro!.className).toBe("atalho");
    const svg = primeiro!.querySelector(".atalho-icone svg")!;
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.children.length).toBeGreaterThan(0);
    expect(primeiro!.querySelector(".atalho-rotulo")!.textContent).toBe("Quero um orçamento");
    expect(secundario!.className).toBe("atalho atalho-secundario");
    expect(secundario!.querySelector("svg")).toBeNull();
  });

  it("rótulo com marcação entra como texto; atalho de ícone desconhecido não é desenhado", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      atalhos: [
        { rotulo: "<img src=x onerror=alert(1)>", icone: "obra" },
        { rotulo: "Sem desenho", icone: "foguete" },
      ],
    } as never);
    await aceitar();
    const botoes = Array.from(grupo()!.querySelectorAll("button"));
    expect(botoes).toHaveLength(1);
    expect(botoes[0]!.querySelector(".atalho-rotulo")!.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(grupo()!.querySelector("img")).toBeNull();
  });

  it("clique envia o rótulo como mensagem do visitante, com o aceite, e os atalhos somem", async () => {
    const b = await abrirJanela(TEMA);
    await aceitar();
    botao("Onde comprar").click();
    await esperarTudo();

    const corpos = corposDeMensagens(b);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]!.texto).toBe("Onde comprar");
    expect(corpos[0]!.aceite).toEqual({ versao: "v1" });
    expect(linhas("visitante")[0]!.querySelector(".msg-texto")!.textContent).toBe("Onde comprar");
    expect(grupo()).toBeNull();
    expect(document.activeElement).toBe(document.getElementById("webchat-texto"));
  });

  it("digitar em vez de tocar também tira os atalhos", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    await digitarEEnviar("Tenho outra dúvida");
    expect(grupo()).toBeNull();
  });

  it("quem já começou a conversa, e a tem de volta na tela, não vê os atalhos de novo na recarga", async () => {
    await abrirJanela(TEMA, {
      extras: { armazenamento: memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" }) },
      historico: [{ id: "h1", de: "visitante", texto: "Oi", em: "2026-11-21T10:00:00Z" }],
    });
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
    expect(grupo()).toBeNull();
  });

  it("com atalhos, as respostas rápidas e os botões da saudação não aparecem na primeira tela", async () => {
    await abrirJanela({
      ...TEMA,
      saudacao: "Escolha:\n[[Opção da saudação]]",
      respostas_rapidas: ["Resposta rápida"],
    });
    await aceitar();
    const textos = Array.from(document.querySelectorAll("button")).map((b) => b.textContent);
    expect(textos).toContain("Quero um orçamento");
    expect(textos).not.toContain("Resposta rápida");
    expect(textos).not.toContain("Opção da saudação");
    expect(document.querySelector(".boas-vindas-texto")!.textContent).toBe("Escolha:");
  });

  it("sem atalhos, as respostas rápidas seguem aparecendo, como sempre", async () => {
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500", respostas_rapidas: ["Resposta rápida"] });
    await aceitar();
    expect(botao("Resposta rápida")).toBeDefined();
  });

  it("clique duplo no atalho envia uma vez só", async () => {
    const b = await abrirJanela(TEMA);
    await aceitar();
    const primeiro = grupo()!.querySelector("button")!;
    primeiro.click();
    primeiro.click();
    await esperarTudo();
    expect(corposDeMensagens(b).map((c) => c.texto)).toEqual(["Quero um orçamento"]);
  });

  it("chat indisponível tira os atalhos", async () => {
    const b = await abrirJanela(TEMA);
    await aceitar();
    expect(grupo()).not.toBeNull();
    b.proximaRespostaDoFluxo(json(401, { error: { code: "unauthenticated", message: "x" } }));
    await reabrirFluxo(b);
    expect(grupo()).toBeNull();
  });

  it("com aberturas pelo botão, quem abre é o agente: os atalhos não aparecem", async () => {
    await abrirJanela({
      ...TEMA,
      aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
    });
    await aceitar();
    expect(grupo()).toBeNull();
    expect(botao("Vendas")).toBeDefined();
  });
});

describe("aceite ao enviar (sem o passo Aceitar e continuar)", () => {
  const TEMA = { ...SEM_COLETA, aceite_ao_enviar: true } as const;

  function temBotao(texto: string): boolean {
    return Array.from(document.querySelectorAll("button")).some((b) => b.textContent === texto);
  }

  it("a janela abre direto na conversa: campo à vista, sem o botão de aceitar, e o aviso debaixo do campo", async () => {
    await abrirJanela(TEMA);
    expect(temBotao("Aceitar e continuar")).toBe(false);
    const form = document.getElementById("webchat-form")!;
    expect(form.style.display).toBe("flex");
    const aviso = document.querySelector<HTMLElement>(".aviso")!;
    // O aviso é o mesmo texto de sempre (a versão v1 do aviso), agora sempre à vista no rodapé.
    expect(aviso.textContent).toContain("Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por");
    expect(aviso.textContent).toContain("Loja Exemplo Ltda");
    expect(form.nextElementSibling).toBe(aviso);
    expect(aviso.closest(".rodape")).not.toBeNull();
  });

  it("a PRIMEIRA mensagem digitada leva o aceite, com a versão do aviso; a segunda não leva", async () => {
    const b = await abrirJanela(TEMA);
    await digitarEEnviar("Oi");
    await digitarEEnviar("Tudo bem?");
    const [primeira, segunda] = corposDeMensagens(b);
    expect(primeira!.aceite).toEqual({ versao: "v1" });
    expect(segunda!.aceite).toBeUndefined();
  });

  it("a primeira mensagem por ATALHO também leva o aceite", async () => {
    const b = await abrirJanela({ ...TEMA, atalhos: [{ rotulo: "Quero um orçamento", icone: "obra" }] });
    // Sem passo de aceite, os atalhos já estão na primeira tela.
    botao("Quero um orçamento").click();
    await esperarTudo();
    const [primeira] = corposDeMensagens(b);
    expect(primeira!.texto).toBe("Quero um orçamento");
    expect(primeira!.aceite).toEqual({ versao: "v1" });
  });

  it("a primeira mensagem por botão da saudação também leva o aceite", async () => {
    const b = await abrirJanela({ ...TEMA, saudacao: "Sobre o que é?\n[[Orçamento]]" });
    botao("Orçamento").click();
    await esperarTudo();
    expect(corposDeMensagens(b)[0]!.aceite).toEqual({ versao: "v1" });
  });

  it("nenhuma mensagem sai sem aceite enquanto o servidor não aceitou a primeira: o reenvio após falha leva de novo", async () => {
    let n = 0;
    const b = await abrirJanela(TEMA, {
      mensagens: (corpo) => {
        n += 1;
        return n === 1
          ? json(500, { error: { code: "internal_error", message: "x" } })
          : json(201, { data: { mensagem_id: corpo.mensagem_id, status: "queued" } });
      },
    });
    await digitarEEnviar("Oi");
    const falha = Array.from(document.querySelectorAll<HTMLElement>(".msg-estado")).find((el) =>
      el.textContent?.includes("tentar de novo"),
    )!;
    falha.click();
    await esperarTudo();
    const [primeira, reenvio] = corposDeMensagens(b);
    expect(primeira!.aceite).toEqual({ versao: "v1" });
    expect(reenvio!.aceite).toEqual({ versao: "v1" });
    expect(reenvio!.mensagem_id).toBe(primeira!.mensagem_id);
  });

  it("se o servidor recusa a primeira mensagem (422), a janela volta ao passo de aceite, e o reenvio leva o aceite", async () => {
    let n = 0;
    const b = await abrirJanela(TEMA, {
      mensagens: (corpo) => {
        n += 1;
        return n === 1
          ? json(422, { error: { code: "validation_failed", message: "Dados inválidos." } })
          : json(201, { data: { mensagem_id: corpo.mensagem_id, status: "queued" } });
      },
    });
    await digitarEEnviar("Oi");
    expect(temBotao("Aceitar e continuar")).toBe(true);
    await aceitar();
    const falha = Array.from(document.querySelectorAll<HTMLElement>(".msg-estado")).find((el) =>
      el.textContent?.includes("tentar de novo"),
    )!;
    falha.click();
    await esperarTudo();
    expect(corposDeMensagens(b).map((c) => c.aceite)).toEqual([{ versao: "v1" }, { versao: "v1" }]);
  });

  it("com algum campo de coleta à vista, o passo de aceite continua, mesmo com o campo ligado", async () => {
    await abrirJanela({
      aceite_ao_enviar: true,
      coleta: { nome: "opcional", telefone: "oculto", email: "oculto" },
    });
    expect(temBotao("Aceitar e continuar")).toBe(true);
    expect(document.getElementById("webchat-form")!.style.display).toBe("none");
  });

  it("desligado (padrão), o passo de aceite continua, com tema e coleta oculta", async () => {
    await abrirJanela({ ...SEM_COLETA, cor_secundaria: "#ff5500" });
    expect(temBotao("Aceitar e continuar")).toBe(true);
  });

  it("sem tema, o passo de aceite e a posição do aviso são os de sempre", async () => {
    await abrirJanela(SEM_COLETA);
    expect(temBotao("Aceitar e continuar")).toBe(true);
    await aceitar();
    // Sem tema, o aviso fica ACIMA do campo.
    expect(document.querySelector(".aviso")!.nextElementSibling).toBe(document.getElementById("webchat-form"));
  });

  it("a configuração adulterada na página (aceite ligado com coleta à vista) não pula o aceite", async () => {
    // O servidor só liga `aceiteAoEnviar` com a coleta oculta; o script confere de novo por conta própria.
    await abrirJanela(
      { aceite_ao_enviar: true, coleta: { nome: "obrigatorio", telefone: "oculto", email: "oculto" } },
      {
        configAdulterada: (bruta) => {
          const dados = JSON.parse(bruta) as { tema: { aceiteAoEnviar: boolean } };
          expect(dados.tema.aceiteAoEnviar).toBe(false);
          dados.tema.aceiteAoEnviar = true;
          return JSON.stringify(dados);
        },
      },
    );
    expect(temBotao("Aceitar e continuar")).toBe(true);
  });
});

describe("cartão de link (só com tema)", () => {
  const TEMA = { ...SEM_COLETA, cor_secundaria: "#ff5500" } as const;
  const TEXTO = "A compra é pela loja oficial:\nhttps://www.loja.example.com/produtos/impermeabilizantes\nQualquer dúvida, chame.";

  it("a linha que é só um endereço vira cartão, e o texto em volta segue em balões, na ordem", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", TEXTO)] });
    await aceitar();

    const main = document.getElementById("webchat-mensagens")!;
    const ordem = Array.from(main.children).map((no) =>
      no.classList.contains("cartao") ? "cartao" : (no.querySelector(".msg-texto")?.textContent ?? no.className),
    );
    expect(ordem).toEqual(["A compra é pela loja oficial:", "cartao", "Qualquer dúvida, chame."]);

    const cartao = main.querySelector(".cartao")!;
    expect(cartao.querySelector(".cartao-texto b")!.textContent).toBe("loja.example.com");
    expect(cartao.querySelector(".cartao-texto")!.textContent).toBe("loja.example.com/produtos/impermeabilizantes");
    const botaoDoCartao = cartao.querySelector("a")!;
    expect(botaoDoCartao.textContent).toBe("Abrir");
    expect(botaoDoCartao.getAttribute("href")).toBe("https://www.loja.example.com/produtos/impermeabilizantes");
    expect(botaoDoCartao.getAttribute("target")).toBe("_blank");
    expect(botaoDoCartao.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(botaoDoCartao.getAttribute("aria-label")).toBe("Abrir: loja.example.com");
  });

  it("endereço do WhatsApp: botão verde com o texto Chamar no WhatsApp", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "É só chamar:\nhttps://wa.me/5511999990000")] });
    await aceitar();
    const botaoDoCartao = document.querySelector(".cartao a")!;
    expect(botaoDoCartao.textContent).toBe("Chamar no WhatsApp");
    expect(botaoDoCartao.className).toBe("cartao-botao cartao-whatsapp");
    expect(botaoDoCartao.getAttribute("href")).toBe("https://wa.me/5511999990000");
    expect(document.querySelector(".cartao-texto b")!.textContent).toBe("WhatsApp");
  });

  it("endereço no meio da frase continua link comum, sem cartão", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "Veja em https://loja.example.com/a e me diga.")] });
    await aceitar();
    expect(document.querySelector(".cartao")).toBeNull();
    expect(document.querySelector(".msg-atendente a")!.getAttribute("href")).toBe("https://loja.example.com/a");
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["usuário e senha", "https://banco.example.com@outro.example.net/entrar"],
    ["marcação", '<a href="https://loja.example.com">clique</a>'],
  ])("linha com %s não vira cartão", async (_nome, linha) => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "Olha:\n" + linha)] });
    await aceitar();
    expect(document.querySelector(".cartao")).toBeNull();
    expect(document.querySelector(".msg-atendente script")).toBeNull();
  });

  it("título e caminho do cartão entram como texto", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "https://loja.example.com/<img%20src=x>?a=<b>")] });
    await aceitar();
    const cartao = document.querySelector(".cartao")!;
    expect(cartao.querySelector("img")).toBeNull();
    expect(cartao.querySelectorAll("b")).toHaveLength(1);
  });

  it("com avatar, o cartão fica alinhado ao balão (depois do avatar pequeno)", async () => {
    await abrirJanela({ ...TEMA, avatar_url: "https://cdn.example.com/a.png" }, { eventos: [evento("m1", "https://loja.example.com/a")] });
    await aceitar();
    expect(document.querySelector(".cartao")!.className).toBe("cartao com-mini");
  });

  it("mensagem com cartão e botões de opção: o cartão vem antes, e os botões ficam por último", async () => {
    await abrirJanela(TEMA, { eventos: [evento("m1", "Veja:\nhttps://loja.example.com/a\n[[Vi]]\n[[Não abriu]]")] });
    await aceitar();
    const main = document.getElementById("webchat-mensagens")!;
    expect(main.lastElementChild!.className).toBe("opcoes");
    expect(main.lastElementChild!.previousElementSibling!.className).toBe("cartao");
  });

  it("anexo numa mensagem que é só um endereço: o anexo vai num balão, e o cartão também aparece", async () => {
    await abrirJanela(TEMA, {
      eventos: [
        evento("m1", "https://loja.example.com/a", {
          anexo: { tipo: "imagem", url: "https://cdn.example.com/foto.png", nome: "foto.png" },
        }),
      ],
    });
    await aceitar();
    expect(document.querySelector(".msg-atendente img")).not.toBeNull();
    expect(document.querySelector(".cartao")).not.toBeNull();
  });

  it("sem tema, a mesma mensagem é um balão só, com o link comum de sempre", async () => {
    await abrirJanela(SEM_COLETA, { eventos: [evento("m1", TEXTO)] });
    await aceitar();
    expect(document.querySelector(".cartao")).toBeNull();
    expect(linhas("atendente")).toHaveLength(1);
    expect(linhas("atendente")[0]!.querySelector(".msg-texto")!.textContent).toBe(TEXTO);
    expect(linhas("atendente")[0]!.querySelectorAll("a")).toHaveLength(1);
  });
});

describe("histórico ao recarregar a página", () => {
  const JA_INICIADA = () => memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" });
  const HISTORICO = [
    { id: "h1", de: "visitante", texto: "Quero um orçamento", em: "2026-11-21T10:00:00Z" },
    { id: "h2", de: "atendimento", texto: "Claro! Para qual cidade?\n[[São Paulo]]\n[[Outra]]", em: "2026-11-21T10:00:05Z" },
    { id: "h3", de: "visitante", texto: "Outra", em: "2026-11-21T10:00:20Z" },
    { id: "h4", de: "atendimento", texto: "Qual cidade?", em: "2026-11-21T10:00:25Z" },
  ];

  /** O texto de cada balão da conversa, na ordem da tela, com quem escreveu. */
  function conversaNaTela(): Array<[string, string]> {
    return Array.from(document.querySelectorAll<HTMLElement>(".msg-visitante, .msg-atendente")).map((l) => [
      l.classList.contains("msg-visitante") ? "visitante" : "atendimento",
      l.querySelector(".msg-texto")?.textContent ?? "",
    ]);
  }

  it("quem volta com a conversa iniciada vê as mensagens de volta, na ordem, de quem as escreveu", async () => {
    await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO });
    expect(conversaNaTela()).toEqual([
      ["visitante", "Quero um orçamento"],
      ["atendimento", "Claro! Para qual cidade?"],
      ["visitante", "Outra"],
      ["atendimento", "Qual cidade?"],
    ]);
    // E a janela já está na conversa, com o campo à vista.
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
  });

  it("o histórico é pedido com o token do visitante no cabeçalho, sem corpo e sem parâmetro na URL", async () => {
    const b = await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO });
    const pedidos = b.chamadas.filter((c) => c.url.includes("/historico"));
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]!.url).toBe("/api/v1/webchat/historico");
    expect(pedidos[0]!.init.method).toBe("GET");
    expect(pedidos[0]!.init.body).toBeUndefined();
    // O token é o que a sessão acabou de devolver para este visitante.
    expect(pedidos[0]!.init.headers?.Authorization).toBe("Bearer T1");
  });

  it("o histórico vem antes de o fluxo de respostas abrir", async () => {
    const b = await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO });
    const ordem = b.chamadas.map((c) => c.url.split("/").pop());
    expect(ordem.indexOf("historico")).toBeGreaterThan(ordem.indexOf("sessao"));
    expect(ordem.indexOf("historico")).toBeLessThan(ordem.indexOf("eventos"));
  });

  it("botões de opção: só os da ÚLTIMA mensagem do atendimento; os das anteriores somem do texto e não viram botão", async () => {
    await abrirJanela(SEM_COLETA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: [...HISTORICO.slice(0, 3), { id: "h4", de: "atendimento", texto: "Qual cidade?\n[[Campinas]]\n[[Santos]]", em: "2026-11-21T10:00:25Z" }],
    });
    expect(Array.from(document.querySelectorAll(".opcoes button")).map((x) => x.textContent)).toEqual(["Campinas", "Santos"]);
    expect(document.querySelectorAll(".opcoes")).toHaveLength(1);
    expect(document.body.textContent).not.toContain("[[");
  });

  it("se a última mensagem é do visitante, não sobra botão de opção nenhum", async () => {
    await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO.slice(0, 3) });
    expect(document.querySelector(".opcoes")).toBeNull();
  });

  it("o histórico não avisa a bolha: não conta como resposta nova (sem não lida, sem som)", async () => {
    const b = await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO });
    const tipos = b.pai.postMessage.mock.calls.map((c) => (c[0] as { tipo: string }).tipo);
    expect(tipos).not.toContain("resposta");
  });

  it("mensagem que o fluxo traz de novo (ainda `sent`) não aparece duas vezes", async () => {
    await abrirJanela(SEM_COLETA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: HISTORICO,
      eventos: [evento("h4", "Qual cidade?") + evento("m5", "Mensagem nova")],
    });
    expect(conversaNaTela().map((x) => x[1])).toEqual([
      "Quero um orçamento",
      "Claro! Para qual cidade?",
      "Outra",
      "Qual cidade?",
      "Mensagem nova",
    ]);
  });

  it("texto do histórico com marcação entra como texto; endereço do atendimento vira link, o do visitante não", async () => {
    await abrirJanela(SEM_COLETA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: [
        { id: "h1", de: "visitante", texto: "<img src=x onerror=alert(1)> https://visitante.example.com", em: "2026-11-21T10:00:00Z" },
        { id: "h2", de: "atendimento", texto: "<script>alert(1)</script> veja https://loja.example.com/a ok", em: "2026-11-21T10:00:05Z" },
      ],
    });
    const [doVisitante] = linhas("visitante");
    const [doAtendimento] = linhas("atendente");
    expect(doVisitante!.querySelector("img")).toBeNull();
    expect(doVisitante!.querySelector("a")).toBeNull();
    expect(doAtendimento!.querySelector("script")).toBeNull();
    expect(doAtendimento!.querySelector("a")!.getAttribute("href")).toBe("https://loja.example.com/a");
  });

  it("anexo do histórico: imagem com a URL que veio, e o aviso quando o arquivo não existe mais", async () => {
    await abrirJanela(SEM_COLETA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: [
        { id: "h1", de: "atendimento", texto: "A foto", em: "2026-11-21T10:00:00Z", anexo: { tipo: "imagem", url: "https://storage.example.com/assinado/foto.png", nome: "foto.png" } },
        { id: "h2", de: "atendimento", texto: "O contrato", em: "2026-11-21T10:00:05Z", anexo_indisponivel: true },
        { id: "h3", de: "atendimento", texto: "Endereço estranho", em: "2026-11-21T10:00:06Z", anexo: { tipo: "imagem", url: "javascript:alert(1)", nome: "x" } },
      ],
    });
    const [comFoto, semArquivo, estranho] = linhas("atendente");
    expect(comFoto!.querySelector("img")!.getAttribute("src")).toBe("https://storage.example.com/assinado/foto.png");
    expect(semArquivo!.textContent).toContain("Arquivo indisponível.");
    expect(estranho!.querySelector("img")).toBeNull();
    expect(estranho!.querySelector("a")).toBeNull();
  });

  it.each([
    ["item que não é objeto", ["texto solto", 5, null]],
    ["item sem id", [{ de: "visitante", texto: "oi" }]],
    ["item sem texto", [{ id: "h1", de: "visitante" }]],
    ["autor desconhecido", [{ id: "h1", de: "sistema", texto: "NOTA INTERNA" }]],
  ])("histórico com %s: o item é ignorado, e a janela abre limpa", async (_nome, historico) => {
    await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico });
    expect(conversaNaTela()).toEqual([]);
    expect(document.body.textContent).not.toContain("NOTA INTERNA");
  });

  it("a janela redesenha no máximo as 50 mais recentes, mesmo se vierem mais", async () => {
    const muitas = Array.from({ length: 70 }, (_, i) => ({ id: `h${i}`, de: "visitante", texto: `n${i}`, em: "2026-11-21T10:00:00Z" }));
    await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: muitas });
    const textos = conversaNaTela().map((x) => x[1]);
    expect(textos).toHaveLength(50);
    expect(textos[0]).toBe("n20");
    expect(textos[49]).toBe("n69");
  });

  it("com tema: o histórico vai nas filas do tema, com cartão de link e avatar pequeno", async () => {
    await abrirJanela(
      { ...SEM_COLETA, cor_secundaria: "#ff5500", avatar_url: "https://cdn.example.com/a.png" },
      {
        extras: { armazenamento: JA_INICIADA() },
        historico: [
          { id: "h1", de: "visitante", texto: "Onde compro?", em: "2026-11-21T10:00:00Z" },
          { id: "h2", de: "atendimento", texto: "Na loja:\nhttps://loja.example.com/a", em: "2026-11-21T10:00:05Z" },
        ],
      },
    );
    expect(linhas("visitante")[0]!.parentElement!.className).toBe("fila fila-visitante");
    expect(linhas("atendente")[0]!.parentElement!.querySelector(".mini")).not.toBeNull();
    expect(document.querySelector(".cartao a")!.getAttribute("href")).toBe("https://loja.example.com/a");
  });

  it("sem tema, o histórico usa os balões de sempre", async () => {
    await abrirJanela(SEM_COLETA, { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO });
    expect(linhas("visitante")[0]!.style.background).toBe("var(--cor)");
    expect(linhas("atendente")[0]!.parentElement!.id).toBe("webchat-mensagens");
  });

  it("visitante novo (sem a marca de iniciada) não pede histórico", async () => {
    const b = await abrirJanela(SEM_COLETA, { historico: HISTORICO });
    expect(b.chamadas.some((c) => c.url.includes("/historico"))).toBe(false);
    expect(conversaNaTela()).toEqual([]);
  });

  it("com aberturas pelo botão cada carga é um visitante novo: não pede histórico", async () => {
    const b = await abrirJanela(
      { ...SEM_COLETA, aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }] },
      { extras: { armazenamento: JA_INICIADA() }, historico: HISTORICO },
    );
    expect(b.chamadas.some((c) => c.url.includes("/historico"))).toBe(false);
  });

  it("depois de recomeçar, a janela recarregada é de visitante novo: não pede histórico e nada volta", async () => {
    const armazenamento = JA_INICIADA();
    await abrirJanela({ ...SEM_COLETA, subtitulo: "Atendimento" }, { extras: { armazenamento, recarregar: vi.fn() }, historico: HISTORICO });
    document.querySelector<HTMLButtonElement>('.acoes button[aria-label="Recomeçar a conversa"]')!.click();
    botao("Recomeçar").click();
    document.body.textContent = "";
    const b = await abrirJanela({ ...SEM_COLETA, subtitulo: "Atendimento" }, { extras: { armazenamento }, historico: HISTORICO });
    expect(b.chamadas.some((c) => c.url.includes("/historico"))).toBe(false);
    expect(conversaNaTela()).toEqual([]);
  });
});

describe("quem volta sem histórico para ver: a janela abre limpa, com boas-vindas e atalhos", () => {
  const JA_INICIADA = () => memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" });
  const TEMA = {
    ...SEM_COLETA,
    saudacao: "Escolha um atalho:",
    atalhos: [{ rotulo: "Quero um orçamento", icone: "obra" }],
  } as const;

  it.each([
    ["a lista vem vazia (conversa parada há mais de um dia)", [] as unknown[]],
    ["a rota responde 500", json(500, { error: { code: "internal_error", message: "x" } })],
    ["a rota responde 429", json(429, { error: { code: "rate_limited", message: "x" } })],
    ["a rota responde 404", json(404, { error: { code: "not_found", message: "x" } })],
  ])("quando %s, aparecem as boas-vindas e os atalhos, e a janela não fica vazia", async (_nome, historico) => {
    await abrirJanela(TEMA, { extras: { armazenamento: JA_INICIADA() }, historico: historico as never });
    expect(document.querySelector(".boas-vindas-texto")!.textContent).toBe("Escolha um atalho:");
    expect(Array.from(document.querySelectorAll(".atalhos button")).map((b) => b.textContent)).toEqual([
      "Quero um orçamento",
    ]);
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
    // A falha do histórico não derruba a janela.
    expect(document.body.textContent).not.toContain("Chat indisponível");
  });

  it("quando a rede falha no histórico, também: boas-vindas e atalhos", async () => {
    await abrirJanela(TEMA, {
      extras: {
        armazenamento: JA_INICIADA(),
        fetch: (url: string) =>
          url.endsWith("/historico")
            ? Promise.reject(new TypeError("fetch failed"))
            : url.endsWith("/sessao")
              ? Promise.resolve(json(200, { data: { token: "T1", visitante_id: "v1", configuracao: {}, atendimento: { estado: "aberto", abre_em: null, aviso: null } } }))
              : Promise.resolve({ status: 200, ok: true, headers: { get: () => null }, json: () => Promise.resolve(null), body: { getReader: () => ({ read: () => Promise.resolve({ done: true }) }) } }),
      },
    });
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
  });

  /** Estoura o prazo do histórico (o único agendamento de 4 s da janela). */
  async function estourarPrazoDoHistorico(b: Bancada): Promise<void> {
    const prazos = b.agendados.filter((a) => a.ms === PRAZO_DO_HISTORICO_MS);
    expect(prazos).toHaveLength(1);
    prazos[0]!.fn();
    await esperarTudo();
  }
  const pedidosDe = (b: Bancada, rota: string) => b.chamadas.filter((c) => c.url.endsWith(rota)).length;

  it("histórico que não responde: passado o prazo, a conversa abre limpa e o fluxo de respostas começa", async () => {
    const b = await abrirJanela(TEMA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: new Promise(() => undefined),
    });
    // Enquanto o prazo não estoura, a janela espera: nada de conversa nem de fluxo.
    expect(pedidosDe(b, "/historico")).toBe(1);
    expect(pedidosDe(b, "/eventos")).toBe(0);
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(0);

    await estourarPrazoDoHistorico(b);
    expect(document.querySelector(".boas-vindas-texto")!.textContent).toBe("Escolha um atalho:");
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
    expect(pedidosDe(b, "/eventos")).toBe(1);
    expect(document.body.textContent).not.toContain("Chat indisponível");
  });

  it("resposta do histórico que chega depois do prazo é ignorada: nada é desenhado nem aberto de novo", async () => {
    let responder: (r: unknown) => void = () => undefined;
    const b = await abrirJanela(TEMA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: new Promise((resolve) => {
        responder = resolve;
      }),
    });
    await estourarPrazoDoHistorico(b);
    responder(json(200, { data: { mensagens: [{ id: "h1", de: "visitante", texto: "Oi", em: "2026-11-21T10:00:00Z" }] } }));
    await esperarTudo();
    expect(document.querySelectorAll(".msg-visitante")).toHaveLength(0);
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
    expect(pedidosDe(b, "/eventos")).toBe(1);
  });

  it("rota do histórico em 429: a conversa abre na hora, sem esperar o prazo, e o prazo depois não reabre nada", async () => {
    const b = await abrirJanela(TEMA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: json(429, { error: { code: "rate_limited", message: "x" } }),
    });
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
    expect(document.getElementById("webchat-form")!.style.display).toBe("flex");
    expect(pedidosDe(b, "/eventos")).toBe(1);

    await estourarPrazoDoHistorico(b);
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(1);
    expect(document.querySelectorAll(".boas-vindas-texto")).toHaveLength(1);
    expect(pedidosDe(b, "/eventos")).toBe(1);
  });

  it("histórico que respondeu a tempo: o prazo, quando estoura, não redesenha nem reabre o fluxo", async () => {
    const b = await abrirJanela(TEMA, {
      extras: { armazenamento: JA_INICIADA() },
      historico: [{ id: "h1", de: "visitante", texto: "Oi", em: "2026-11-21T10:00:00Z" }],
    });
    expect(document.querySelectorAll(".msg-visitante")).toHaveLength(1);
    await estourarPrazoDoHistorico(b);
    expect(document.querySelectorAll(".msg-visitante")).toHaveLength(1);
    expect(document.querySelectorAll(".atalhos button")).toHaveLength(0);
    expect(pedidosDe(b, "/eventos")).toBe(1);
  });

  it("quem abre o chat pela primeira vez não agenda prazo de histórico", async () => {
    const b = await abrirJanela(TEMA);
    expect(b.agendados.filter((a) => a.ms === PRAZO_DO_HISTORICO_MS)).toHaveLength(0);
  });

  it("quem volta sem histórico não é perguntado do aceite de novo, e a mensagem dele segue sem o aceite", async () => {
    const b = await abrirJanela(TEMA, { extras: { armazenamento: JA_INICIADA() }, historico: [] });
    expect(Array.from(document.querySelectorAll("button")).some((x) => x.textContent === "Aceitar e continuar")).toBe(false);
    botao("Quero um orçamento").click();
    await esperarTudo();
    const [envio] = corposDeMensagens(b);
    expect(envio!.texto).toBe("Quero um orçamento");
    // O aceite já foi registrado na primeira conversa; se o servidor o pedir de novo (422), a
    // janela volta ao passo de aceite, como sempre fez.
    expect(envio!.aceite).toBeUndefined();
  });

  it("sem atalhos no tema, quem volta sem histórico revê os botões pedidos pela saudação", async () => {
    await abrirJanela(
      { ...SEM_COLETA, saudacao: "Sobre o que é?\n[[Orçamento]]\n[[Suporte]]" },
      { extras: { armazenamento: JA_INICIADA() }, historico: [] },
    );
    expect(Array.from(document.querySelectorAll(".opcoes button")).map((x) => x.textContent)).toEqual(["Orçamento", "Suporte"]);
  });
});

describe("ajustes da revisão: aceite com aberturas, recomeçar com envio em voo, rodapé à vista", () => {
  it("aceite ao enviar NÃO vale com aberturas pelo botão: o passo de aceite continua", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      aceite_ao_enviar: true,
      aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
    });
    expect(Array.from(document.querySelectorAll("button")).some((x) => x.textContent === "Aceitar e continuar")).toBe(true);
    expect(document.getElementById("webchat-form")!.style.display).toBe("none");
  });

  it("com aceite ao enviar, o rodapé está à vista, com o campo e o aviso de privacidade dentro dele", async () => {
    await abrirJanela({ ...SEM_COLETA, aceite_ao_enviar: true });
    const rodape = document.querySelector<HTMLElement>(".rodape")!;
    expect(rodape.style.display).toBe("block");
    const aviso = rodape.querySelector<HTMLElement>(".aviso")!;
    expect(aviso.textContent).toContain("você concorda com o tratamento dos seus dados");
    expect(aviso.style.display).toBe("");
    expect(rodape.querySelector("#webchat-texto")).not.toBeNull();
    // O passo (aceite/coleta) está fechado: o aviso não ficou preso nele.
    expect(document.querySelector<HTMLElement>(".passo")!.style.display).toBe("none");
    expect(document.querySelector(".passo .aviso")).toBeNull();
  });

  it("recomeçar com um envio em voo: a resposta que chega depois não regrava o token nem a marca de iniciada", async () => {
    let soltar: (r: unknown) => void = () => undefined;
    const pendente = new Promise((resolver) => {
      soltar = resolver;
    });
    const armazenamento = memoria();
    const recarregar = vi.fn();
    await abrirJanela(
      { ...SEM_COLETA, aceite_ao_enviar: true },
      { extras: { armazenamento, recarregar }, mensagens: () => pendente },
    );
    await digitarEEnviar("Oi");
    // Com o envio ainda em voo, o visitante recomeça.
    document.querySelector<HTMLButtonElement>('.acoes button[aria-label="Recomeçar a conversa"]')!.click();
    botao("Recomeçar").click();
    expect(recarregar).toHaveBeenCalledTimes(1);
    expect(armazenamento.mapa.size).toBe(0);

    // A resposta do envio antigo chega, com token novo: nada volta para o armazenamento.
    soltar(json(201, { data: { mensagem_id: "x", status: "queued", token_novo: "T-ANTIGO" } }));
    await esperarTudo();
    expect(armazenamento.mapa.size).toBe(0);
  });

  it("depois de recomeçar, a janela não agenda reenvio nem reconexão", async () => {
    const b = await abrirJanela({ ...SEM_COLETA, aceite_ao_enviar: true }, { extras: { recarregar: vi.fn() } });
    const antes = b.agendados.length;
    document.querySelector<HTMLButtonElement>('.acoes button[aria-label="Recomeçar a conversa"]')!.click();
    botao("Recomeçar").click();
    await digitarEEnviar("depois de recomeçar");
    expect(corposDeMensagens(b)).toHaveLength(0);
    expect(b.agendados.length).toBe(antes);
  });
});

describe("atalho com descrição e com resposta pronta", () => {
  const RESPOSTA = "Claro! Para qual cidade?\n[[Campinas]]\n[[Santos]]";
  const TEMA = {
    ...SEM_COLETA,
    saudacao: "Escolha um atalho:",
    mostrar_digitando: true,
    atalhos: [
      { rotulo: "Onde comprar", icone: "loja" },
      {
        rotulo: "Quero um orçamento",
        icone: "obra",
        descricao: "Construtora, engenharia e outros",
        resposta: RESPOSTA,
      },
    ],
  } as const;
  const PRONTA = { id: "r1", texto: RESPOSTA, em: "2026-11-21T10:00:01Z" };
  /** O servidor: devolve a resposta pronta só para o pedido que traz o índice do atalho que a tem. */
  const servidor = (corpo: Record<string, unknown>) =>
    json(201, {
      data: { mensagem_id: corpo.mensagem_id, status: "ingested", ...(corpo.atalho === 1 ? { resposta: PRONTA } : {}) },
    });

  function cartao(rotulo: string): HTMLButtonElement {
    const achado = Array.from(document.querySelectorAll<HTMLElement>(".atalho .atalho-rotulo")).find(
      (r) => r.textContent === rotulo,
    );
    if (!achado) throw new Error("atalho ausente: " + rotulo);
    return achado.closest("button") as HTMLButtonElement;
  }
  const textosDoAtendimento = () =>
    Array.from(document.querySelectorAll<HTMLElement>(".msg-atendente .msg-texto")).map((t) => t.textContent);
  const opcoesNaTela = () => Array.from(document.querySelectorAll(".opcoes button")).map((b) => b.textContent);

  it("o cartão com descrição mostra a segunda linha abaixo do rótulo; o sem descrição fica como sempre", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    const comDescricao = cartao("Quero um orçamento");
    const textos = comDescricao.querySelector(".atalho-textos")!;
    expect(Array.from(textos.children).map((c) => [c.className, c.textContent])).toEqual([
      ["atalho-rotulo", "Quero um orçamento"],
      ["atalho-descricao", "Construtora, engenharia e outros"],
    ]);

    const semDescricao = cartao("Onde comprar");
    expect(semDescricao.querySelector(".atalho-textos")).toBeNull();
    expect(semDescricao.querySelector(".atalho-descricao")).toBeNull();
    expect(Array.from(semDescricao.children).map((c) => c.className)).toEqual(["atalho-icone", "atalho-rotulo"]);
  });

  it("descrição com marcação entra como texto", async () => {
    await abrirJanela({
      ...SEM_COLETA,
      atalhos: [{ rotulo: "Orçamento", icone: "obra", descricao: "<img src=x onerror=alert(1)>" }],
    });
    await aceitar();
    expect(cartao("Orçamento").querySelector(".atalho-descricao")!.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector(".atalhos img")).toBeNull();
  });

  it("o texto da resposta pronta não está na página antes do clique", async () => {
    await abrirJanela(TEMA);
    await aceitar();
    expect(document.documentElement.innerHTML).not.toContain("Para qual cidade");
  });

  it("clique no atalho com resposta pronta: vai o rótulo e o ÍNDICE da configuração, nunca a descrição nem a resposta", async () => {
    const b = await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();

    const corpos = corposDeMensagens(b);
    expect(corpos).toHaveLength(1);
    expect(corpos[0]).toMatchObject({ texto: "Quero um orçamento", atalho: 1, aceite: { versao: "v1" } });
    expect(Object.keys(corpos[0]!).sort()).toEqual(["aceite", "atalho", "mensagem_id", "texto"]);
    expect(linhas("visitante")[0]!.querySelector(".msg-texto")!.textContent).toBe("Quero um orçamento");
  });

  it("a resposta pronta aparece na hora, depois da fala do visitante, com os botões que ela pede e sem \"digitando\"", async () => {
    await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();

    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);
    expect(opcoesNaTela()).toEqual(["Campinas", "Santos"]);
    expect(document.querySelector(".msg-digitando")).toBeNull();
    expect(document.querySelector(".atalhos")).toBeNull();
    const ordem = Array.from(document.querySelectorAll(".msg-visitante, .msg-atendente")).map((l) =>
      l.classList.contains("msg-visitante") ? "visitante" : "atendimento",
    );
    expect(ordem).toEqual(["visitante", "atendimento"]);
  });

  it("a resposta pronta aparece uma vez só: o fluxo traz a mesma linha depois e ela é ignorada", async () => {
    const b = await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();

    b.proximosEventos([evento("r1", RESPOSTA)]);
    await reabrirFluxo(b);
    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);
    expect(opcoesNaTela()).toEqual(["Campinas", "Santos"]);
  });

  it("se o fluxo entrega a resposta antes de o envio voltar, ela também aparece uma vez só", async () => {
    let responder: (r: unknown) => void = () => undefined;
    const b = await abrirJanela(TEMA, {
      mensagens: () =>
        new Promise((resolve) => {
          responder = resolve;
        }) as never,
    });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();

    b.proximosEventos([evento("r1", RESPOSTA)]);
    await reabrirFluxo(b);
    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);

    const [corpo] = corposDeMensagens(b);
    responder(servidor(corpo!));
    await esperarTudo();
    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);
  });

  it("a mensagem seguinte do visitante é comum: sem índice, e o \"digitando\" volta", async () => {
    const b = await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();
    botao("Campinas").click();
    await esperarTudo();

    const corpos = corposDeMensagens(b);
    expect(corpos).toHaveLength(2);
    expect(corpos[1]!.texto).toBe("Campinas");
    expect(corpos[1]).not.toHaveProperty("atalho");
    expect(document.querySelector(".msg-digitando")).not.toBeNull();
  });

  it("atalho SEM resposta pronta: o pedido sai como sempre saiu, sem índice, e a janela espera o agente", async () => {
    const b = await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    cartao("Onde comprar").click();
    await esperarTudo();

    const [corpo] = corposDeMensagens(b);
    expect(Object.keys(corpo!).sort()).toEqual(["aceite", "mensagem_id", "texto"]);
    expect(textosDoAtendimento()).toEqual([]);
    expect(document.querySelector(".msg-digitando")).not.toBeNull();
  });

  it("digitar o rótulo em vez de tocar não manda índice: é mensagem comum", async () => {
    const b = await abrirJanela(TEMA, { mensagens: servidor });
    await aceitar();
    await digitarEEnviar("Quero um orçamento");
    expect(corposDeMensagens(b)[0]).not.toHaveProperty("atalho");
  });

  it("o índice é o da lista da configuração, mesmo quando um atalho anterior não é desenhado", async () => {
    const b = await abrirJanela(
      {
        ...SEM_COLETA,
        atalhos: [
          { rotulo: "Sem desenho", icone: "foguete" },
          { rotulo: "Quero um orçamento", icone: "obra", resposta: RESPOSTA },
        ],
      } as never,
      { mensagens: servidor },
    );
    await aceitar();
    expect(document.querySelectorAll(".atalho")).toHaveLength(1);
    cartao("Quero um orçamento").click();
    await esperarTudo();
    expect(corposDeMensagens(b)[0]!.atalho).toBe(1);
  });

  it("envio que falhou e é tentado de novo leva o mesmo índice", async () => {
    let tentativas = 0;
    const b = await abrirJanela(TEMA, {
      mensagens: (corpo) => {
        tentativas += 1;
        return tentativas === 1 ? json(500, { error: { code: "internal_error", message: "x" } }) : servidor(corpo);
      },
    });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();
    expect(textosDoAtendimento()).toEqual([]);

    (linhas("visitante")[0]!.querySelector(".msg-estado") as HTMLElement).click();
    await esperarTudo();
    const corpos = corposDeMensagens(b);
    expect(corpos).toHaveLength(2);
    expect(corpos[1]!.mensagem_id).toBe(corpos[0]!.mensagem_id);
    expect(corpos[1]!.atalho).toBe(1);
    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);
  });

  it("servidor que não devolve a resposta (índice recusado, ou envio que não saiu): a janela espera o agente", async () => {
    await abrirJanela(TEMA, {
      mensagens: (corpo) => json(201, { data: { mensagem_id: corpo.mensagem_id, status: "ingested" } }),
    });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();
    expect(textosDoAtendimento()).toEqual([]);
    expect(document.querySelector(".msg-digitando")).not.toBeNull();
  });

  it.each([
    ["sem id", { texto: "Oi", em: "2026-11-21T10:00:01Z" }],
    ["com texto que não é texto", { id: "r1", texto: 5, em: "2026-11-21T10:00:01Z" }],
    ["que é uma lista", [PRONTA]],
  ])("resposta malformada (%s) é ignorada, e a conversa segue", async (_nome, resposta) => {
    await abrirJanela(TEMA, {
      mensagens: (corpo) => json(201, { data: { mensagem_id: corpo.mensagem_id, status: "ingested", resposta } }),
    });
    await aceitar();
    cartao("Quero um orçamento").click();
    await esperarTudo();
    expect(textosDoAtendimento()).toEqual([]);
    expect(document.body.textContent).not.toContain("Chat indisponível");
  });

  it("ao recarregar, o histórico mostra as duas falas (a do visitante e a resposta pronta), com os botões dela", async () => {
    await abrirJanela(TEMA, {
      extras: { armazenamento: memoria({ "webchat:wck_teste": "T0", "webchat:wck_teste:iniciada": "1" }) },
      historico: [
        { id: "h1", de: "visitante", texto: "Quero um orçamento", em: "2026-11-21T10:00:00Z" },
        { id: "r1", de: "atendimento", texto: RESPOSTA, em: "2026-11-21T10:00:01Z" },
      ],
    });
    expect(linhas("visitante").map((l) => l.querySelector(".msg-texto")!.textContent)).toEqual(["Quero um orçamento"]);
    expect(textosDoAtendimento()).toEqual(["Claro! Para qual cidade?"]);
    expect(opcoesNaTela()).toEqual(["Campinas", "Santos"]);
    // A conversa já começou: os atalhos não voltam.
    expect(document.querySelector(".atalhos")).toBeNull();
  });
});
