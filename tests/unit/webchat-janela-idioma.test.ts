/**
 * A janela do chat no site fala o idioma da ORGANIZAÇÃO.
 *
 * Antes, todo texto da janela era português do Brasil escrito à mão: uma loja em Portugal, com a
 * organização em `pt-PT`, mostrava ao visitante "Digite sua mensagem", "Seu telefone" e um exemplo
 * de telefone com +55. A janela não tem sessão nem seletor de idioma, então quem decide é o
 * `organizations.locale`, lido pela rota (`idiomaDoAviso`) e passado a `montarJanela`.
 *
 * Três partes, e o teste prende as três:
 *   - o HTML do servidor (`lang`, aviso, campo, botão) traduzido;
 *   - as frases do script, que chegam traduzidas em `#webchat-config.textos`;
 *   - a lista de frases do servidor (`FRASES_DO_SCRIPT_DA_JANELA`) igual às `t("…")` do script.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";
import { montarJanela } from "@/lib/channels/webchat/janela-html";
import {
  FRASES_DO_SCRIPT_DA_JANELA,
  textosDoScriptDaJanela,
} from "@/lib/channels/webchat/textos-da-janela";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

const CAMINHO = resolve(process.cwd(), "public/webchat-janela.js");
const FONTE_DO_SCRIPT = readFileSync(CAMINHO, "utf8");
const modulo = createRequire(CAMINHO)(CAMINHO) as {
  iniciar: (opcoes: Record<string, unknown>) => unknown;
  validarColeta: (
    valores: Record<string, string>,
    coleta: Record<string, string>,
  ) => { erros: Record<string, string> };
};

const MARCA: MarcaDeSaida = {
  nome: "Loja Exemplo",
  logoUrl: null,
  accent: "#506d48",
  accentFg: "#ffffff",
  origens: { nome: "padrao", cor: "padrao" },
};

function janela(idioma?: Idioma) {
  return montarJanela({
    chave: "wck_teste",
    marca: MARCA,
    config: { coleta: { nome: "obrigatorio", telefone: "obrigatorio", email: "obrigatorio" } } as never,
    controlador: { razaoSocial: "Loja Exemplo, Lda.", politicaUrl: "https://loja.exemplo.pt/privacidade" },
    origens: [],
    ...(idioma ? { idioma } : {}),
  }).html;
}

function configDoHtml(html: string): { idioma: string; textos: Record<string, string> } {
  const documento = new DOMParser().parseFromString(html, "text/html");
  return JSON.parse(documento.getElementById("webchat-config")!.textContent ?? "null");
}

/** As frases que o script passa por `t("…")`, lidas do arquivo (com ou sem quebra de linha). */
function frasesDoScript(): string[] {
  const achadas = new Set<string>();
  for (const m of FONTE_DO_SCRIPT.matchAll(/(?<![\w.$])t\(\s*"((?:[^"\\]|\\.)*)"/g)) {
    achadas.add(JSON.parse(`"${m[1]}"`) as string);
  }
  return [...achadas].sort();
}

describe("a lista de frases do servidor é a do script", () => {
  it("toda t(\"…\") do script está na lista, e toda frase da lista está no script", () => {
    expect(frasesDoScript()).toEqual([...FRASES_DO_SCRIPT_DA_JANELA].sort());
  });

  it("toda frase da janela existe no dicionário, com espanhol", () => {
    const doServidor = ["Digite sua mensagem", "Mensagem", "Enviar"];
    const semEntrada = [...FRASES_DO_SCRIPT_DA_JANELA, ...doServidor].filter(
      (frase) => !DICIONARIO[frase]?.es,
    );
    expect(semEntrada).toEqual([]);
  });
});

describe("o HTML da janela", () => {
  it("sem idioma, é o português do Brasil de antes, e o script não recebe tradução", () => {
    const html = janela();
    expect(html).toContain('<html lang="pt-BR"');
    expect(html).toContain('placeholder="Digite sua mensagem"');
    expect(html).toContain("Ao enviar a primeira mensagem, você concorda com o tratamento");
    expect(configDoHtml(html)).toMatchObject({ idioma: "pt-BR", textos: {} });
    expect(janela("pt-BR")).toBe(html);
  });

  it("numa organização em pt-PT, fala português europeu", () => {
    const html = janela("pt-PT");
    expect(html).toContain('<html lang="pt-PT"');
    expect(html).toContain('placeholder="Escreva a sua mensagem"');
    expect(html).toContain("Ao enviar a primeira mensagem, concorda com o tratamento dos seus dados por");
    // Fora do JSON (cujas CHAVES são as frases em pt-BR), nada do português do Brasil.
    const semConfig = html.replace(/<script type="application\/json"[\s\S]*?<\/script>/, "");
    expect(semConfig).not.toContain("você");
    expect(semConfig).not.toContain("Digite");

    const config = configDoHtml(html);
    expect(config.idioma).toBe("pt-PT");
    expect(config.textos["Seu telefone"]).toBe("O seu telefone");
    expect(config.textos["Recebemos sua mensagem. Nossa equipe responde por aqui."]).toBe(
      "Recebemos a sua mensagem. A nossa equipa responde por aqui.",
    );
    // O exemplo de telefone deixa de ser brasileiro.
    expect(config.textos["Use o telefone com + e o código do país, por exemplo +55 11 99999-9999."]).toContain(
      "+351",
    );
  });

  it("em espanhol, o HTML e as frases do script saem em espanhol", () => {
    const html = janela("es");
    expect(html).toContain('<html lang="es"');
    expect(html).toContain('placeholder="Escribe tu mensaje"');
    expect(configDoHtml(html).textos["Fechar chat"]).toBe("Cerrar chat");
  });

  it("os textos levam só o que muda: frase igual ao original não viaja", () => {
    const textos = textosDoScriptDaJanela("pt-PT");
    expect(Object.entries(textos).filter(([de, para]) => de === para)).toEqual([]);
    expect(textos).not.toHaveProperty("Fechar chat"); // igual em pt-PT
  });
});

describe("o script mostra as frases traduzidas", () => {
  function montarDom(html: string) {
    const documento = new DOMParser().parseFromString(html, "text/html");
    document.body.textContent = "";
    Array.from(documento.body.childNodes).forEach((no) =>
      document.body.appendChild(document.importNode(no, true)),
    );
  }

  async function abrir(idioma?: Idioma) {
    montarDom(janela(idioma));
    modulo.iniciar({
      documento: document,
      janela: window,
      pai: { postMessage: vi.fn() },
      fetch: (url: string) =>
        url.endsWith("/sessao")
          ? Promise.resolve({
              status: 200,
              ok: true,
              headers: { get: () => null },
              json: () => Promise.resolve({ data: { token: "T1", visitante_id: "v1", configuracao: {} } }),
              body: null,
            })
          : new Promise(() => {}),
      agendar: () => {},
      armazenamento: null,
      caminho: "/chat/wck_teste",
    });
    await new Promise<void>((r) => setTimeout(r, 0));
  }

  function aceitar(rotulo: string) {
    const botao = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === rotulo);
    if (!botao) throw new Error("botão ausente: " + rotulo);
    botao.click();
  }

  it("pt-PT: aceite, coleta e erros de validação em português europeu", async () => {
    await abrir("pt-PT");
    expect(document.querySelector('button[aria-label="Fechar chat"]')).not.toBeNull();
    expect(document.body.textContent).toContain("concorda com o tratamento dos seus dados por");
    aceitar("Aceitar e continuar");

    const rotulos = Array.from(document.querySelectorAll("form.coleta label")).map((l) => l.textContent);
    expect(rotulos).toEqual([
      "O seu nome (obrigatório)",
      "O seu telefone (obrigatório)",
      "O seu e-mail (obrigatório)",
    ]);

    (document.querySelector("form.coleta") as HTMLFormElement).dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    const tela = document.getElementById("webchat-app")!.textContent;
    expect(tela).toContain("Indique o seu nome.");
    expect(tela).toContain("Indique o seu telefone.");
    expect(tela).not.toContain("Informe seu");
  });

  it("pt-BR: o mesmo caminho segue com o texto de antes", async () => {
    await abrir();
    aceitar("Aceitar e continuar");
    const rotulos = Array.from(document.querySelectorAll("form.coleta label")).map((l) => l.textContent);
    expect(rotulos[0]).toBe("Seu nome (obrigatório)");
    expect(modulo.validarColeta({ nome: "", telefone: "", email: "" }, { nome: "obrigatorio" }).erros.nome).toBe(
      "Informe seu nome.",
    );
  });
});

describe("o cabeçalho e o aviso da janela", () => {
  function comLogo(logoUrl: string | null, razaoSocial: string) {
    return montarJanela({
      chave: "wck_teste",
      marca: { ...MARCA, logoUrl },
      config: { titulo: "Fale connosco" } as never,
      controlador: { razaoSocial, politicaUrl: null },
      origens: [],
    }).html;
  }

  it("com logo, o nome não aparece de novo ao lado dele, mas segue para o leitor de tela", () => {
    const html = comLogo("https://loja.exemplo.pt/logo.png", "Loja Exemplo, Lda.");
    expect(html).toContain('<strong class="so-leitor">Loja Exemplo</strong><span>Fale connosco</span>');
  });

  it("sem logo, o nome continua visível", () => {
    expect(comLogo(null, "Loja Exemplo")).toContain("<strong>Loja Exemplo</strong><span>Fale connosco</span>");
  });

  it("razão social que já termina em ponto não ganha outro (\"Lda..\")", () => {
    const html = comLogo(null, "Loja Exemplo, Lda.");
    expect(html).toContain("<strong>Loja Exemplo, Lda.</strong>");
    expect(html).not.toContain("Lda.</strong>.");
    expect(comLogo(null, "Loja Exemplo")).toContain("<strong>Loja Exemplo</strong>.");
  });

  it("o script também não duplica o ponto no aviso do aceite", async () => {
    const html = comLogo("https://loja.exemplo.pt/logo.png", "Loja Exemplo, Lda.");
    const documento = new DOMParser().parseFromString(html, "text/html");
    document.body.textContent = "";
    Array.from(documento.body.childNodes).forEach((no) => document.body.appendChild(document.importNode(no, true)));
    modulo.iniciar({
      documento: document,
      janela: window,
      pai: { postMessage: vi.fn() },
      fetch: () => new Promise(() => {}),
      agendar: () => {},
      armazenamento: null,
      caminho: "/chat/wck_teste",
    });
    await new Promise<void>((r) => setTimeout(r, 0));
    const aviso = document.querySelector(".aviso")!.textContent ?? "";
    expect(aviso).toContain("Loja Exemplo, Lda.");
    expect(aviso).not.toContain("Lda..");
  });
});

describe("o cabeçalho não repete o nome", () => {
  function cabecalho(logoUrl: string | null, titulo?: string) {
    const html = montarJanela({
      chave: "wck_teste",
      marca: { ...MARCA, logoUrl },
      config: (titulo === undefined ? {} : { titulo }) as never,
      controlador: { razaoSocial: null, politicaUrl: null },
      origens: [],
    }).html;
    return html.match(/<div class="marca">[\s\S]*?<\/div>/)![0];
  }

  it("com logo e sem título próprio, só o logo aparece (o nome fica para o leitor de tela)", () => {
    expect(cabecalho("https://loja.exemplo.pt/logo.png")).toBe(
      '<div class="marca"><strong class="so-leitor">Loja Exemplo</strong></div>',
    );
  });

  it("sem logo e sem título próprio, o nome aparece uma vez só", () => {
    expect(cabecalho(null)).toBe('<div class="marca"><strong>Loja Exemplo</strong></div>');
    expect(cabecalho(null, "Loja Exemplo")).toBe('<div class="marca"><strong>Loja Exemplo</strong></div>');
  });
});
