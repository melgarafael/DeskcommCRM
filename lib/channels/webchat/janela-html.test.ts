/**
 * `montarJanela` é pura: HTML e CSP saem daqui. Testa o que a janela pública não pode errar:
 * quem pode embutir (frame-ancestors), escape de todo texto do banco e o JSON que não fecha
 * a tag de script.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";

import type { ConfiguracaoDoChat, TemaDoChat } from "./config";
import { montarJanela, temaDaJanela } from "./janela-html";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

const MARCA: MarcaDeSaida = {
  nome: "Loja Exemplo",
  logoUrl: null,
  accent: "#506d48",
  accentFg: "#ffffff",
  origens: { nome: "padrao", cor: "padrao" },
};

const CHAVE = `wck_${"A".repeat(43)}`;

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
  "texto_sobre_cor",
] as const;

/**
 * Os casos escrevem configuração e tema num objeto só, para caberem numa linha de tabela. Aqui
 * eles são separados como o banco guarda: tema de um lado, configuração do outro.
 */
function separar(tudo: unknown): { config: never; tema: never } {
  const config: Record<string, unknown> = { ...(tudo as Record<string, unknown>) };
  const tema: Record<string, unknown> = {};
  for (const campo of CAMPOS_DO_TEMA) {
    if (campo in config) {
      tema[campo] = config[campo];
      delete config[campo];
    }
  }
  return { config: config as never, tema: tema as never };
}

type Entrada = Parameters<typeof montarJanela>[0];

/** Nos casos, `config` leva configuração e tema juntos; `separar` os divide antes de montar. */
type Sobrescrito = Partial<Omit<Entrada, "config" | "tema">> & { config?: ConfiguracaoDoChat & TemaDoChat };

function janela(sobrescrito: Sobrescrito = {}): { html: string; csp: string } {
  return montarJanela({
    chave: CHAVE,
    marca: MARCA,
    controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: null },
    origens: [],
    ...sobrescrito,
    ...separar(sobrescrito.config ?? {}),
  });
}

/** O valor de `frame-ancestors` da política, sem o `;` final. */
function ancestrais(csp: string): string {
  const diretiva = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("frame-ancestors"));
  return diretiva ?? "";
}

describe("montarJanela: frame-ancestors", () => {
  it("lista vazia de origens dá 'none': ninguém embute a janela", () => {
    expect(ancestrais(janela().csp)).toBe("frame-ancestors 'none'");
  });

  it("dois domínios entram os dois, separados por espaço, e mais nada", () => {
    const { csp } = janela({ origens: ["https://a.example.com", "https://b.example.com:8443"] });
    expect(ancestrais(csp)).toBe("frame-ancestors https://a.example.com https://b.example.com:8443");
  });

  it("item malicioso com ';' e espaço é descartado, sem injetar diretiva", () => {
    const { csp } = janela({ origens: ["https://a.com; script-src *", "https://b.example.com"] });
    expect(csp).not.toContain("script-src *");
    expect(ancestrais(csp)).toBe("frame-ancestors https://b.example.com");
  });

  it("só origens com forma de origem: caminho, http comum e lixo caem fora", () => {
    const { csp } = janela({
      origens: ["https://a.example.com/caminho", "http://a.example.com", "javascript:alert(1)", "http://localhost:3000"],
    });
    expect(ancestrais(csp)).toBe("frame-ancestors http://localhost:3000");
  });

  it("lista só com itens inválidos volta a 'none'", () => {
    expect(ancestrais(janela({ origens: ["https://a.com; x"] }).csp)).toBe("frame-ancestors 'none'");
  });
});

describe("montarJanela: política de conteúdo", () => {
  it("traz base-uri, object-src, form-action e default-src travados", () => {
    const { csp } = janela();
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
  });

  it("img-src libera https (a URL assinada do Storage, do anexo de imagem) sem abrir script nem conexão", () => {
    const { csp } = janela();
    const img = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("img-src"));
    expect(img).toBe("img-src 'self' https: data:");
    expect(csp).not.toMatch(/script-src[^;]*https:/);
    expect(csp).not.toMatch(/connect-src[^;]*https:/);
  });
});

/** Luminância relativa WCAG de um hex #rrggbb. Só para o teste medir o lado do texto. */
function luminancia(hex: string): number {
  const canal = (i: number): number => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(0) + 0.7152 * canal(1) + 0.0722 * canal(2);
}

function corDoTexto(html: string): string {
  const casou = /--cor-texto: (#[0-9a-fA-F]{6})/.exec(html);
  expect(casou).not.toBeNull();
  return casou![1]!;
}

describe("montarJanela: cor da configuração", () => {
  it("a cor da configuração sobrepõe a da marca", () => {
    const { html } = janela({ config: { cor: "#0b3d91" } });
    expect(html).toContain("--cor: #0b3d91");
    expect(html).not.toContain("--cor: #506d48");
  });

  it("sem cor na configuração, vale a cor da marca", () => {
    const { html } = janela({ config: {} });
    expect(html).toContain("--cor: #506d48");
    expect(html).toContain("--cor-texto: #ffffff");
  });

  it.each(["red", "#12", "#gggggg", "rgb(0,0,0)"])("cor inválida (%j) é ignorada e usa a marca", (cor) => {
    const { html } = janela({ config: { cor } as never });
    expect(html).toContain("--cor: #506d48");
    expect(html).toContain("--cor-texto: #ffffff");
  });

  it("cor clara da configuração dá texto escuro", () => {
    const { html } = janela({ config: { cor: "#ffeb3b" } });
    expect(html).toContain("--cor: #ffeb3b");
    expect(luminancia(corDoTexto(html))).toBeLessThan(0.1);
  });

  it("cor escura da configuração dá texto claro", () => {
    const { html } = janela({ config: { cor: "#0b3d91" } });
    expect(html).toContain("--cor: #0b3d91");
    expect(luminancia(corDoTexto(html))).toBeGreaterThan(0.8);
  });
});

describe("montarJanela: HTML", () => {
  it("título com <script> sai escapado, e a tag crua não aparece", () => {
    const { html } = janela({ config: { titulo: "<script>alert(1)</script>" } });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("sem título na configuração, a aba leva o nome da marca, nunca o do produto", () => {
    const { html } = janela({ config: {} });
    expect(html).toContain("<title>Loja Exemplo</title>");
  });

  it("JSON da configuração com </script> não fecha a tag do config", () => {
    const { html } = janela({ config: { saudacao: "fim </script><img src=x onerror=alert(1)>" } });
    // Duas tags de fechamento: a do config e a do script externo. Nenhuma a mais.
    expect(html.split("</script>").length - 1).toBe(2);
    expect(html).not.toContain("<img src=x");
  });

  it("o config vai dentro de application/json com id webchat-config", () => {
    const { html } = janela({ chave: CHAVE, config: { titulo: "Oi" } });
    expect(html).toContain('<script type="application/json" id="webchat-config">');
    expect(html).toContain(CHAVE);
  });

  it("cor da marca vai em variáveis CSS --cor e --cor-texto", () => {
    const { html } = janela();
    expect(html).toContain("--cor: #506d48");
    expect(html).toContain("--cor-texto: #ffffff");
  });

  it("referencia o script da janela", () => {
    expect(janela().html).toContain('<script src="/webchat-janela.js" defer></script>');
  });

  it("política nula: aviso sem link", () => {
    const { html } = janela({ controlador: { razaoSocial: "Loja", politicaUrl: null } });
    expect(html).toContain("Loja");
    expect(html).not.toContain('target="_blank"');
    expect(html).not.toMatch(/<a [^>]*href=/);
  });

  it("política com URL: link com target e rel seguros", () => {
    const { html } = janela({
      controlador: { razaoSocial: "Loja", politicaUrl: "https://loja.example.com/privacidade" },
    });
    expect(html).toContain(
      '<a href="https://loja.example.com/privacidade" target="_blank" rel="noopener noreferrer">',
    );
  });

  it("nome da organização com HTML é escapado no aviso", () => {
    const { html } = janela({ controlador: { razaoSocial: '"><img src=x>', politicaUrl: null } });
    expect(html).not.toContain("<img src=x>");
  });

  it("tem área de mensagens vazia e campo de texto no rodapé", () => {
    const { html } = janela();
    expect(html).toContain('id="webchat-mensagens"');
    expect(html).toContain('id="webchat-texto"');
  });

  it("o campo de texto é textarea, para Shift+Enter quebrar linha", () => {
    const { html } = janela();
    expect(html).toContain('<textarea id="webchat-texto"');
    expect(html).not.toMatch(/<input[^>]*id="webchat-texto"/);
    expect(html).toContain(".entrada textarea");
    expect(html).toContain("resize: none");
  });

  it("os campos da coleta (nome, telefone, e-mail) têm estilo, e não o padrão cru do navegador", () => {
    const { html } = janela();
    // O formulário da coleta nasce no JS com a classe `coleta`; o estilo vem desta folha.
    expect(html).toMatch(/\.coleta input \{[^}]*border: 1px solid #d1d5db[^}]*border-radius: 8px/);
    expect(html).toMatch(/\.coleta input \{[^}]*width: 100%/);
    expect(html).toMatch(/\.coleta label \{/);
    expect(html).toMatch(/\.coleta input:focus \{[^}]*var\(--cor\)/);
    expect(html).toContain('.coleta input[aria-invalid="true"]');
  });
});

/** Extrai o objeto JSON do elemento <script id="webchat-config"> do HTML. */
function dadosDaJanela(html: string): unknown {
  const casou = /<script type="application\/json" id="webchat-config">([\s\S]*?)<\/script>/.exec(
    html,
  );
  expect(casou).not.toBeNull();
  return JSON.parse(casou![1]!);
}

describe("montarJanela: dados da janela (Tarefa 10a)", () => {
  it("com tudo ausente, o JSON tem os padroes", () => {
    const dados = dadosDaJanela(janela().html) as Record<string, unknown>;
    expect(dados.avatar).toBeNull();
    expect(dados.autoAbrirSegundos).toBe(0);
    expect(dados.som).toBe(false);
    expect(dados.respostasRapidas).toEqual([]);
  });

  it("com tudo preenchido, tem os valores", () => {
    const dados = dadosDaJanela(
      janela({
        config: {
          avatar_url: "https://example.com/avatar.png",
          auto_abrir_segundos: 30,
          som: true,
          respostas_rapidas: ["Sim", "Nao"],
        },
      }).html,
    ) as Record<string, unknown>;
    expect(dados.avatar).toBe("https://example.com/avatar.png");
    expect(dados.autoAbrirSegundos).toBe(30);
    expect(dados.som).toBe(true);
    expect(dados.respostasRapidas).toEqual(["Sim", "Nao"]);
  });

  it("respostas_rapidas com </script> nao fecha a tag do config", () => {
    const { html } = janela({
      config: { respostas_rapidas: ["fim </script><img src=x onerror=alert(1)>"] },
    });
    // Duas tags de fechamento: a do config e a do script externo. Nenhuma a mais.
    expect(html.split("</script>").length - 1).toBe(2);
    expect(html).not.toContain("<img src=x");
  });

  it("valor com < dentro de respostas_rapidas sai escapado no JSON", () => {
    const dados = dadosDaJanela(
      janela({ config: { respostas_rapidas: ["texto <tag> e & mais"] } }).html,
    ) as Record<string, unknown>;
    expect(dados.respostasRapidas).toEqual(["texto <tag> e & mais"]);
  });
});

/** --- Tema por canal: cor secundária, fonte e linha "Online" --- */

function sha256(texto: string): string {
  return createHash("sha256").update(texto).digest("hex");
}

/** Uma configuração com todos os campos de antes do tema preenchidos, e nenhum campo de tema. */
const CONFIG_SEM_TEMA = {
  titulo: "Atendimento",
  saudacao: "Olá! Como posso ajudar?",
  cor: "#0b3d91",
  coleta: { nome: "obrigatorio", telefone: "opcional", email: "oculto" },
  formato: "painel",
  posicao: "esquerda",
  avatar_url: "https://cdn.example.com/avatar.png",
  auto_abrir_segundos: 30,
  som: true,
  respostas_rapidas: ["Sim", "Não"],
  aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
  teto_anonimo: 50,
} as const;

function janelaDeOuro(config: unknown): { html: string; csp: string } {
  return montarJanela({
    chave: CHAVE,
    marca: MARCA,
    ...separar(config),
    controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: "https://loja.example.com/privacidade" },
    origens: ["https://loja.example.com"],
  });
}

describe("montarJanela: sem tema, a janela é byte a byte a de antes do tema", () => {
  // Os resumos foram medidos rodando a versão ANTERIOR ao tema (revisão 68c6cfe) com estas
  // mesmas entradas. Quem tem o chat no ar e não configurou tema recebe exatamente este HTML e
  // esta CSP. Se um destes resumos mudar, a mudança alcançou quem não pediu: ou é engano, ou é
  // decisão que precisa ser dita no PR (e aí o resumo novo entra aqui, medido de novo).
  it.each([
    ["configuração vazia", {}, "39e25bfa9f1e0dcd2de1e9dddd66f72d6a6073e6a0b895baaf577ecd47639370"],
    ["configuração completa, sem campo de tema", CONFIG_SEM_TEMA, "b1f7be9a44f0d2c36a1bc77fd0826a9f5da68ed38b7b5b2aa40e9decb37b0f47"],
  ])("%s", (_nome, config, resumoDoHtml) => {
    const { html, csp } = janelaDeOuro(config);
    expect(sha256(html)).toBe(resumoDoHtml);
    expect(sha256(csp)).toBe("bad7d345e19cfb716ef5bc45e50e0d0c7c8ae6b6653267e1a768ef7a676fec81");
  });

  it("sem o campo `tema` na entrada (quem chama como a versão anterior chamava), sai a mesma janela", () => {
    const entrada = {
      chave: CHAVE,
      marca: MARCA,
      config: CONFIG_SEM_TEMA as never,
      controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: "https://loja.example.com/privacidade" },
      origens: ["https://loja.example.com"],
    };
    expect(sha256(montarJanela(entrada).html)).toBe(
      "b1f7be9a44f0d2c36a1bc77fd0826a9f5da68ed38b7b5b2aa40e9decb37b0f47",
    );
    expect(montarJanela({ ...entrada, tema: {} }).html).toBe(montarJanela(entrada).html);
  });

  it("campo de tema posto DENTRO da configuração é ignorado: o tema só vale na chave irmã", () => {
    const sem = janelaDeOuro(CONFIG_SEM_TEMA);
    const com = montarJanela({
      chave: CHAVE,
      marca: MARCA,
      config: { ...CONFIG_SEM_TEMA, cor_secundaria: "#ff5500", fonte: "sora", mostrar_online: true } as never,
      controlador: { razaoSocial: "Loja Exemplo Ltda", politicaUrl: "https://loja.example.com/privacidade" },
      origens: ["https://loja.example.com"],
    });
    expect(com.html).toBe(sem.html);
    expect(com.csp).toBe(sem.csp);
  });

  it.each([
    ["cor secundária em branco", { cor_secundaria: "" }],
    ["fonte do sistema", { fonte: "sistema" }],
    ["online desligado", { mostrar_online: false }],
    ["os três juntos, todos no valor de tirar", { cor_secundaria: "", fonte: "sistema", mostrar_online: false }],
    ["avatar no tamanho normal", { avatar_tamanho: "normal" }],
    ["indicador de digitação desligado", { mostrar_digitando: false }],
    ["subtítulo, título das boas-vindas e texto do campo em branco", { subtitulo: "", boas_vindas_titulo: "", placeholder: "" }],
    ["lista de atalhos vazia", { atalhos: [] }],
    ["aceite ao enviar desligado", { aceite_ao_enviar: false }],
    ["texto sobre a cor escolhido, sem nenhum campo de tema da janela", { texto_sobre_cor: "claro" }],
    ["só o tema da bolha (que não é da janela)", { bolha: { texto: "Oi", cor: "#112233" } }],
  ])("valor que tira o tema (%s) devolve a mesma janela da configuração sem o campo", (_nome, extra) => {
    const sem = janelaDeOuro(CONFIG_SEM_TEMA);
    const com = janelaDeOuro({ ...CONFIG_SEM_TEMA, ...extra });
    expect(com.html).toBe(sem.html);
    expect(com.csp).toBe(sem.csp);
  });
});

describe("temaDaJanela", () => {
  it.each([
    ["nada", {}, null],
    ["cor secundária", { cor_secundaria: "#ff5500" }, { corSecundaria: "#ff5500", fonte: "sistema", online: false, avatarGrande: false }],
    ["fonte sora", { fonte: "sora" }, { corSecundaria: null, fonte: "sora", online: false, avatarGrande: false }],
    ["fonte inter", { fonte: "inter" }, { corSecundaria: null, fonte: "inter", online: false, avatarGrande: false }],
    ["online", { mostrar_online: true }, { corSecundaria: null, fonte: "sistema", online: true, avatarGrande: false }],
    [
      "avatar grande com avatar",
      { avatar_tamanho: "grande", avatar_url: "https://cdn.example.com/a.gif" },
      { corSecundaria: null, fonte: "sistema", online: false, avatarGrande: true },
    ],
    ["avatar grande sem avatar_url", { avatar_tamanho: "grande" }, null],
    ["avatar grande com avatar_url vazia", { avatar_tamanho: "grande", avatar_url: "" }, null],
    ["avatar normal com avatar", { avatar_tamanho: "normal", avatar_url: "https://cdn.example.com/a.gif" }, null],
    ["cor secundária que não é hex (gravada por fora)", { cor_secundaria: "red" }, null],
    ["fonte fora da lista (gravada por fora)", { fonte: "comic" }, null],
    ["online que não é booleano (gravado por fora)", { mostrar_online: "sim" }, null],
  ])("%s", (_nome, config, esperado) => {
    const partes = separar(config);
    // O que a linha da tabela não diz fica no padrão: sem textos, sem atalhos, com o passo de aceite.
    const padrao = { subtitulo: null, boasVindasTitulo: null, placeholder: null, atalhos: [], aceiteAoEnviar: false };
    expect(temaDaJanela(partes.config, partes.tema)).toEqual(esperado === null ? null : { ...padrao, ...esperado });
  });
});

describe("montarJanela: com tema", () => {
  it("a cor secundária vai em --cor-2, com o texto calculado pelo contraste", () => {
    const clara = janela({ config: { cor: "#0b3d91", cor_secundaria: "#ffeb3b" } }).html;
    expect(clara).toContain("--cor: #0b3d91");
    expect(clara).toContain("--cor-2: #ffeb3b");
    const textoClara = /--cor-2-texto: (#[0-9a-fA-F]{6})/.exec(clara)![1]!;
    expect(luminancia(textoClara)).toBeLessThan(0.1);

    const escura = janela({ config: { cor_secundaria: "#3b0764" } }).html;
    const textoEscura = /--cor-2-texto: (#[0-9a-fA-F]{6})/.exec(escura)![1]!;
    expect(luminancia(textoEscura)).toBeGreaterThan(0.8);
  });

  it("tema sem cor secundária: --cor-2 repete a cor e o texto dela", () => {
    const { html } = janela({ config: { cor: "#0b3d91", mostrar_online: true } });
    expect(html).toContain("--cor-2: #0b3d91");
    expect(/--cor-2-texto: (#[0-9a-fA-F]{6})/.exec(html)![1]).toBe(corDoTexto(html));
  });

  it("tema sem cor nenhuma na configuração: --cor-2 é a cor da marca", () => {
    const { html } = janela({ config: { fonte: "inter" } });
    expect(html).toContain("--cor-2: #506d48");
    expect(html).toContain("--cor-2-texto: #ffffff");
  });

  it("marca a página com a classe tema e traz a folha do tema", () => {
    const { html } = janela({ config: { mostrar_online: true } });
    expect(html).toMatch(/<html lang="pt-BR" class="tema" style="/);
    expect(html).toContain(".tema .entrada button");
    expect(html).toContain("var(--cor-2)");
  });

  it.each([
    ["sora", "Webchat Sora", "/webchat-fontes/sora-100-800-latin.woff2"],
    ["inter", "Webchat Inter", "/webchat-fontes/inter-100-900-latin.woff2"],
  ] as const)("fonte %s: @font-face da própria origem, classe e font-src 'self'", (fonte, familia, arquivo) => {
    const { html, csp } = janela({ config: { fonte } });
    expect(html).toContain(`class="tema fonte-${fonte}"`);
    expect(html).toContain(`@font-face { font-family: "${familia}"`);
    expect(html).toContain(`src: url("${arquivo}") format("woff2")`);
    expect(html).toContain("font-display: swap");
    expect(csp.split(";").map((d) => d.trim())).toContain("font-src 'self'");
  });

  it("a janela nunca busca fonte em terceiro: nenhuma URL de fora no CSS nem na CSP de fonte", () => {
    for (const fonte of ["sora", "inter"] as const) {
      const { html, csp } = janela({ config: { fonte } });
      const folha = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
      expect(folha).not.toMatch(/url\(\s*["']?(https?:)?\/\//);
      expect(folha).not.toContain("@import");
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)/);
      expect(csp).not.toMatch(/font-src[^;]*(https:|\*|data:)/);
    }
  });

  it("tema sem fonte própria não traz @font-face nem font-src", () => {
    const { html, csp } = janela({ config: { cor_secundaria: "#ff5500" } });
    expect(html).not.toContain("@font-face");
    expect(csp).not.toContain("font-src");
  });

  it("o tema não afrouxa o resto da política: script, conexão e enquadramento seguem iguais", () => {
    const sem = janela({ origens: ["https://a.example.com"] }).csp;
    const com = janela({ origens: ["https://a.example.com"], config: { fonte: "sora", cor_secundaria: "#ff5500" } }).csp;
    expect(com).toBe(`${sem}; font-src 'self'`);
  });

  it("mostrar_online sem subtítulo põe a linha Online, marcada como automática; sem ele, a linha não existe", () => {
    const com = janela({ config: { mostrar_online: true } }).html;
    // Sem avatar, o ponto vai ao lado do texto (com avatar, o script o põe sobre o avatar).
    expect(com).toContain(
      '<span class="status status-automatico"><i class="online" aria-hidden="true"></i>Online</span>',
    );
    const sem = janela({ config: { cor_secundaria: "#ff5500" } }).html;
    expect(sem).not.toContain('class="status');
  });

  it("com avatar, o ponto de online não vai no HTML: é o script que o põe sobre o avatar", () => {
    const { html } = janela({ config: { mostrar_online: true, avatar_url: "https://cdn.example.com/a.png" } });
    expect(html).toContain('<span class="status status-automatico">Online</span>');
  });

  it("subtítulo: é a linha debaixo do título, escapada, e não é marcada como automática", () => {
    const { html } = janela({ config: { titulo: "Lia", subtitulo: "Atendimento <b>agora</b>", mostrar_online: true } });
    expect(html).toContain(
      '<span class="status"><i class="online" aria-hidden="true"></i>Atendimento &lt;b&gt;agora&lt;/b&gt;</span>',
    );
    expect(html).not.toContain("status-automatico");
    expect(html).not.toContain("<b>agora</b>");
  });

  it("com tema, o cabeçalho mostra o título do chat e NÃO o nome nem o logo da marca", () => {
    const comLogo = { ...MARCA, logoUrl: "https://cdn.example.com/logo.png" };
    const { html } = janela({ marca: comLogo, config: { titulo: "Lia", subtitulo: "Atendimento" } });
    const cabecalho = /<header class="cabecalho">([\s\S]*?)<\/header>/.exec(html)![1]!;
    expect(cabecalho).toContain("<strong>Lia</strong>");
    expect(cabecalho).not.toContain("Loja Exemplo");
    expect(cabecalho).not.toContain("<img");
  });

  it("sem título configurado, o cabeçalho com tema cai no nome da marca (o título padrão do chat)", () => {
    const { html } = janela({ config: { subtitulo: "Atendimento" } });
    expect(html).toContain('<div class="marca"><strong>Loja Exemplo</strong><span class="status">Atendimento</span></div>');
  });

  it("sem tema, o cabeçalho segue com a marca em cima e o título embaixo", () => {
    const { html } = janela({ config: { titulo: "Lia" } });
    expect(html).toContain('<div class="marca"><strong>Loja Exemplo</strong><span>Lia</span></div>');
  });

  it("o nome do controlador no aviso de privacidade não muda com o tema", () => {
    const sem = janela({ config: { titulo: "Lia" } }).html;
    const com = janela({ config: { titulo: "Lia", subtitulo: "Atendimento" } }).html;
    const aviso = (html: string) => /<p class="aviso">([\s\S]*?)<\/p>/.exec(html)![1];
    expect(aviso(com)).toBe(aviso(sem));
    expect(aviso(com)).toContain("<strong>Loja Exemplo Ltda</strong>");
    expect((dadosDaJanela(com) as { tema: { nomeDoControlador: string } }).tema.nomeDoControlador).toBe(
      "Loja Exemplo Ltda",
    );
  });

  it("texto do campo de mensagem: o configurado, escapado; sem ele, o de sempre", () => {
    expect(janela({ config: { placeholder: 'Diga "oi" <aqui>' } }).html).toContain(
      'placeholder="Diga &quot;oi&quot; &lt;aqui&gt;"',
    );
    expect(janela({ config: { mostrar_online: true } }).html).toContain('placeholder="Digite sua mensagem"');
  });

  it("os atalhos e o título das boas-vindas vão no JSON da janela, e só lá", () => {
    const { html } = janela({
      config: {
        boas_vindas_titulo: "Olá! <eu>",
        atalhos: [
          { rotulo: "Orçamento </script><img src=x>", icone: "obra" },
          { rotulo: "Falar com alguém", icone: "telefone", secundario: true },
        ],
      },
    });
    const tema = (dadosDaJanela(html) as { tema: Record<string, unknown> }).tema;
    expect(tema.boasVindasTitulo).toBe("Olá! <eu>");
    expect(tema.atalhos).toEqual([
      { rotulo: "Orçamento </script><img src=x>", icone: "obra", secundario: false },
      { rotulo: "Falar com alguém", icone: "telefone", secundario: true },
    ]);
    // O rótulo não fecha a tag do JSON nem vira marcação da página.
    expect(html.split("</script>").length - 1).toBe(2);
    expect(html).not.toContain("<img src=x>");
  });

  it("a descrição e o sinal de resposta pronta vão no JSON só quando existem; o TEXTO da resposta nunca vai para a página", () => {
    const { html } = janela({
      config: {
        atalhos: [
          {
            rotulo: "Orçamento",
            icone: "obra",
            descricao: "Construtora, engenharia e outros",
            resposta: "Texto da resposta pronta que fica no servidor",
          },
          { rotulo: "Onde comprar", icone: "loja" },
        ],
      },
    });
    const tema = (dadosDaJanela(html) as { tema: Record<string, unknown> }).tema;
    expect(tema.atalhos).toEqual([
      { rotulo: "Orçamento", icone: "obra", secundario: false, descricao: "Construtora, engenharia e outros", comResposta: true },
      // Sem os campos novos, o atalho vai com as três chaves de sempre.
      { rotulo: "Onde comprar", icone: "loja", secundario: false },
    ]);
    expect(html).not.toContain("Texto da resposta pronta que fica no servidor");
  });

  it("a folha do tema traz a segunda linha do cartão do atalho", () => {
    const { html } = janela({ config: { atalhos: [{ rotulo: "Orçamento", icone: "obra", descricao: "Obras e reformas" }] } });
    expect(html).toMatch(/\.tema \.atalho-textos \{[^}]*flex-direction: column/);
    expect(html).toMatch(/\.tema \.atalho-descricao \{[^}]*font-size: \.7rem/);
  });
});

describe("montarJanela: aceite ao enviar", () => {
  const OCULTA = { nome: "oculto", telefone: "oculto", email: "oculto" } as const;
  const aceite = (config: Record<string, unknown>) =>
    (dadosDaJanela(janela({ config: config as never }).html) as { tema: { aceiteAoEnviar: boolean } }).tema.aceiteAoEnviar;

  it("vale com o campo ligado E a coleta toda oculta", () => {
    expect(aceite({ aceite_ao_enviar: true, coleta: OCULTA })).toBe(true);
  });

  it.each([
    ["coleta ausente (cada campo vale opcional)", undefined],
    ["nome opcional", { ...OCULTA, nome: "opcional" }],
    ["telefone obrigatório", { ...OCULTA, telefone: "obrigatorio" }],
    ["e-mail opcional", { ...OCULTA, email: "opcional" }],
    ["coleta só com dois campos ocultos (o terceiro vale opcional)", { nome: "oculto", telefone: "oculto" }],
  ])("com %s, o passo de aceite continua", (_nome, coleta) => {
    expect(aceite({ aceite_ao_enviar: true, ...(coleta ? { coleta } : {}) })).toBe(false);
  });

  it("com aberturas pelo botão, o passo de aceite continua mesmo com a coleta oculta", () => {
    expect(
      aceite({
        aceite_ao_enviar: true,
        coleta: OCULTA,
        aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
      }),
    ).toBe(false);
  });

  it("desligado, o passo de aceite continua mesmo com a coleta oculta", () => {
    expect(aceite({ mostrar_online: true, coleta: OCULTA })).toBe(false);
  });

  it("a versão do aviso e o texto do aviso são os mesmos com e sem o aceite ao enviar", () => {
    const com = janela({ config: { aceite_ao_enviar: true, coleta: OCULTA } }).html;
    const sem = janela({ config: { mostrar_online: true, coleta: OCULTA } }).html;
    const aviso = (html: string) => /<p class="aviso">([\s\S]*?)<\/p>/.exec(html)![1];
    expect(aviso(com)).toBe(aviso(sem));
    expect((dadosDaJanela(com) as { versaoDoAviso: string }).versaoDoAviso).toBe("v1");
  });
});

describe("montarJanela: cores derivadas do tema", () => {
  const variavel = (html: string, nome: string) => new RegExp(`--${nome}: ([^;"]+)`).exec(html)?.[1];

  it("cor escura: links e pílulas usam a própria cor sobre branco", () => {
    const { html } = janela({ config: { cor: "#0b3d91", mostrar_online: true } });
    expect(variavel(html, "cor-tinta")).toBe("#0b3d91");
  });

  it("cor clara demais para escrever sobre branco: links e pílulas caem na tinta escura", () => {
    const { html } = janela({ config: { cor: "#ffeb3b", mostrar_online: true } });
    expect(variavel(html, "cor-tinta")).toBe("#15203b");
  });

  it("traz os tons derivados da cor secundária, todos em hex, e os canais para o brilho do cabeçalho", () => {
    const { html } = janela({ config: { cor: "#0b3d91", cor_secundaria: "#0db044" } });
    for (const nome of ["cor-b", "cor-2-escura", "cor-2-clara", "cor-2-suave", "cor-2-suave-b", "cor-2-icone"]) {
      expect(variavel(html, nome)).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(variavel(html, "cor-2-rgb")).toBe("13, 176, 68");
  });

  it("o ícone do atalho se destaca do fundo suave (3:1 ou mais), também com secundária clara", () => {
    for (const cor of ["#0db044", "#ffeb3b", "#ffffff", "#000000"]) {
      const { html } = janela({ config: { cor_secundaria: cor } });
      const icone = variavel(html, "cor-2-icone")!;
      const fundo = variavel(html, "cor-2-suave")!;
      const [clara, escura] = [luminancia(fundo), luminancia(icone)].sort((a, b) => b - a) as [number, number];
      expect((clara + 0.05) / (escura + 0.05)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("montarJanela: com tema (JSON da janela e valor hostil)", () => {

  it("o JSON da janela leva tema só quando há tema", () => {
    expect(dadosDaJanela(janela().html)).not.toHaveProperty("tema");
    expect((dadosDaJanela(janela({ config: { mostrar_online: true } }).html) as { tema: unknown }).tema).toMatchObject({
      online: true,
      avatarGrande: false,
    });
    expect((dadosDaJanela(janela({ config: { fonte: "sora" } }).html) as { tema: unknown }).tema).toMatchObject({
      online: false,
      avatarGrande: false,
    });
    expect(
      (
        dadosDaJanela(
          janela({ config: { avatar_tamanho: "grande", avatar_url: "https://cdn.example.com/a.gif" } }).html,
        ) as { tema: unknown }
      ).tema,
    ).toMatchObject({ online: false, avatarGrande: true });
  });

  it("valor hostil gravado por fora não chega ao style nem à classe", () => {
    const { html } = janela({
      config: {
        cor_secundaria: '#fff;} body{display:none} </style><script>alert(1)</script>',
        fonte: 'sora" onload="alert(1)',
        mostrar_online: true,
      } as never,
    });
    expect(html).not.toContain("display:none");
    expect(html).not.toContain("alert(1)");
    expect(html).toMatch(/<html lang="pt-BR" class="tema" style="/);
  });
});

describe("fontes da janela: os arquivos existem e são os de app/fonts", () => {
  const raiz = process.cwd();

  it.each(["sora-100-800-latin.woff2", "inter-100-900-latin.woff2"])("%s", (arquivo) => {
    const servido = readFileSync(resolve(raiz, "public/webchat-fontes", arquivo));
    const origem = readFileSync(resolve(raiz, "app/fonts", arquivo));
    // Assinatura de um WOFF2.
    expect(servido.subarray(0, 4).toString("latin1")).toBe("wOF2");
    expect(sha256(servido.toString("base64"))).toBe(sha256(origem.toString("base64")));
  });

  it("todo arquivo de fonte que a folha cita existe em public/", () => {
    for (const fonte of ["sora", "inter"] as const) {
      const { html } = janela({ config: { fonte } });
      const caminho = /src: url\("(\/webchat-fontes\/[^"]+)"\)/.exec(html)![1]!;
      expect(existsSync(resolve(raiz, "public", caminho.slice(1)))).toBe(true);
    }
  });

  it("a licença acompanha as fontes e nomeia as duas famílias", () => {
    const licenca = readFileSync(resolve(raiz, "public/webchat-fontes/OFL.txt"), "utf8");
    expect(licenca).toContain("SIL Open Font License, Version 1.1");
    expect(licenca).toContain("The Inter Project Authors");
    expect(licenca).toContain("The Sora Project Authors");
  });
});

describe("montarJanela: janela moderna, só com tema", () => {
  it("com tema, o botão de enviar é um ícone SVG com nome acessível", () => {
    const { html } = janela({ config: { cor_secundaria: "#ff5500" } });
    expect(html).toMatch(
      /<button id="webchat-enviar" type="submit" aria-label="Enviar"><svg [^>]*aria-hidden="true" focusable="false">/,
    );
    expect(html).not.toContain(">Enviar</button>");
    // O desenho é marcação fixa: nenhum script, nenhum manipulador, nada de fora.
    const svg = /<svg[\s\S]*?<\/svg>/.exec(html)![0];
    expect(svg).not.toMatch(/on[a-z]+=|href|<script|url\(/i);
  });

  it("sem tema, o botão de enviar é o escrito, como sempre", () => {
    const { html } = janela();
    expect(html).toContain('<button id="webchat-enviar" type="submit">Enviar</button>');
    expect(html).not.toContain("<svg");
  });

  it("com tema, a folha traz o cabeçalho em gradiente com base curva, a cápsula do campo e o botão de enviar", () => {
    const { html } = janela({ config: { mostrar_online: true } });
    expect(html).toMatch(/\.tema \.cabecalho \{[^}]*radial-gradient[^}]*linear-gradient\(135deg, var\(--cor\), var\(--cor-b\)\)/);
    expect(html).toMatch(/\.tema \.cabecalho::after \{[^}]*border-radius: 18px 18px 0 0/);
    expect(html).toMatch(/\.tema \.entrada \{[^}]*border-radius: 18px/);
    expect(html).toMatch(/\.tema \.entrada button \{[^}]*border-radius: 13px[^}]*var\(--cor-2\)/);
  });

  it("a folha traz os balões, as pílulas de opção, os atalhos e o cartão de link do tema", () => {
    const { html } = janela({ config: { mostrar_online: true } });
    expect(html).toMatch(/\.tema \.msg \{[^}]*border-radius: 18px 18px 18px 6px/);
    expect(html).toMatch(/\.tema \.msg-visitante \{[^}]*border-radius: 18px 18px 6px 18px[^}]*linear-gradient/);
    expect(html).toMatch(/\.tema \.opcao \{[^}]*border: 1\.5px solid var\(--cor-tinta\)[^}]*border-radius: 99px/);
    expect(html).toMatch(/\.tema \.atalhos \{[^}]*grid-template-columns: 1fr 1fr/);
    expect(html).toMatch(/\.tema \.atalho-secundario \{[^}]*grid-column: 1 \/ -1[^}]*border-style: dashed/);
    expect(html).toMatch(/\.tema \.cartao-whatsapp \{/);
  });

  it("todo foco de botão e de link fica visível na folha do tema", () => {
    const { html } = janela({ config: { mostrar_online: true } });
    expect(html).toMatch(/\.tema button:focus-visible, \.tema a:focus-visible \{[^}]*outline: 3px solid/);
    expect(html).toMatch(/\.tema \.entrada:focus-within \{[^}]*border-color/);
  });

  it("quem pediu menos movimento não recebe animação nem transição da folha do tema", () => {
    const { html } = janela({ config: { fonte: "sora", mostrar_online: true, cor_secundaria: "#ff5500" } });
    const folha = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    expect(folha).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tema \*, \.tema \*::before, \.tema \*::after \{[^}]*animation: none !important;[^}]*transition: none !important;/,
    );
    // Sem tema, a folha segue sem animação nenhuma.
    expect(/<style>([\s\S]*?)<\/style>/.exec(janela().html)![1]).not.toMatch(/animation|@keyframes|transition/);
  });
});

describe("montarJanela: indicador de digitação", () => {
  it("o JSON leva digitando só quando ligado", () => {
    expect(dadosDaJanela(janela().html)).not.toHaveProperty("digitando");
    expect(dadosDaJanela(janela({ config: { mostrar_digitando: false } }).html)).not.toHaveProperty("digitando");
    expect((dadosDaJanela(janela({ config: { mostrar_digitando: true } }).html) as { digitando: unknown }).digitando).toBe(
      true,
    );
  });

  it("ligar o indicador não é tema: a janela não ganha a classe nem a folha do tema", () => {
    const { html, csp } = janela({ config: { mostrar_digitando: true } });
    expect(html).not.toContain('class="tema');
    expect(html).not.toContain("--cor-2");
    expect(csp).toBe(janela().csp);
  });
});

describe("montarJanela: texto sobre a cor secundária (texto_sobre_cor)", () => {
  const variavel = (html: string, nome: string) => new RegExp(`--${nome}: ([^;"]+)`).exec(html)?.[1];
  const VERDE = "#0db044";

  it("automático: o texto sobre a secundária sai pelo contraste (no verde médio, escuro)", () => {
    const { html } = janela({ config: { cor_secundaria: VERDE } });
    expect(variavel(html, "cor-2-texto")).not.toBe("#ffffff");
    expect(variavel(janela({ config: { cor_secundaria: VERDE, texto_sobre_cor: "automatico" } }).html, "cor-2-texto")).toBe(
      variavel(html, "cor-2-texto"),
    );
  });

  it("claro: branco sobre a secundária; escuro: tinta escura", () => {
    expect(variavel(janela({ config: { cor_secundaria: VERDE, texto_sobre_cor: "claro" } }).html, "cor-2-texto")).toBe("#ffffff");
    expect(variavel(janela({ config: { cor_secundaria: "#0b3d91", texto_sobre_cor: "escuro" } }).html, "cor-2-texto")).toBe(
      "#15203b",
    );
  });

  it("vale também quando a secundária é a própria cor do chat (tema sem cor secundária)", () => {
    const { html } = janela({ config: { cor: VERDE, mostrar_online: true, texto_sobre_cor: "claro" } });
    expect(variavel(html, "cor-2")).toBe(VERDE);
    expect(variavel(html, "cor-2-texto")).toBe("#ffffff");
  });

  it("não mexe no texto do cabeçalho, que fica sobre a cor do chat e segue pelo contraste", () => {
    const sem = janela({ config: { cor: "#ffeb3b", cor_secundaria: VERDE } }).html;
    const com = janela({ config: { cor: "#ffeb3b", cor_secundaria: VERDE, texto_sobre_cor: "claro" } }).html;
    expect(corDoTexto(com)).toBe(corDoTexto(sem));
  });

  it("valor estranho gravado por fora cai no cálculo e não chega ao style", () => {
    const { html } = janela({
      config: { cor_secundaria: VERDE, texto_sobre_cor: 'claro; } body{display:none} </style>' } as never,
    });
    expect(html).not.toContain("display:none");
    expect(variavel(html, "cor-2-texto")).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("montarJanela: o aviso de privacidade do rodapé é legível", () => {
  it("a cor do aviso sobre o fundo branco do rodapé tem contraste de 4,5:1 ou mais", () => {
    const { html } = janela({ config: { mostrar_online: true } });
    const cor = /\.tema \.rodape \.aviso \{[^}]*color: (#[0-9a-f]{6})/.exec(html)![1]!;
    const fundo = /\.tema \.rodape \{[^}]*background: (#[0-9a-f]{3,6})/.exec(html)![1]!;
    expect(fundo).toBe("#fff");
    const [clara, escura] = [luminancia("#ffffff"), luminancia(cor)];
    expect((clara + 0.05) / (escura + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
