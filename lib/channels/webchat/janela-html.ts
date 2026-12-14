/**
 * A janela do chat no site (spec 36, F2): o HTML que `GET /chat/<chave>` devolve.
 *
 * Função PURA: não lê banco, não lê env. Quem reúne os dados é a rota. Daqui saem duas
 * coisas: o HTML, e a política de conteúdo (CSP) que a própria resposta carrega. A CSP traz
 * `frame-ancestors` com as origens da conexão: é isso que decide quem pode embutir a janela,
 * no lugar do `X-Frame-Options: DENY` do painel.
 *
 * O comportamento da conversa (enviar, receber, aceite) fica no arquivo
 * `/webchat-janela.js`. Aqui só há a estrutura e os dados que esse script lê.
 *
 * Todo texto que vem do banco passa por `escaparHtml`. A configuração vai em
 * `<script type="application/json">`, com `<`, `>` e `&` escapados, para que nenhum valor
 * feche a tag.
 *
 * ─── Tema por canal ────────────────────────────────────────────────────────
 *
 * Cor secundária, fonte, a linha "Online" e o avatar grande são opcionais e vêm do tema
 * (`metadata.webchat_tema`, chave irmã de `webchat`; ver `config.ts`), resolvidos por `temaDaJanela`. SEM nenhum deles, o
 * HTML e a CSP saem byte a byte como sempre saíram: a folha do tema, a classe `tema`, as
 * variáveis `--cor-2` e o campo `tema` do JSON só existem quando há tema. É o que deixa quem não
 * configurou nada com a janela que já tinha.
 */
import { melhorFrenteSobre } from "@/lib/branding/contraste";
import type { MarcaDeSaida } from "@/lib/branding/saida";

import { TEXTO_DO_AVISO_VERSAO, type ConfiguracaoDoChat, type TemaDoChat } from "./config";

export interface EntradaDaJanela {
  chave: string;
  marca: MarcaDeSaida;
  config: ConfiguracaoDoChat;
  /** O tema por canal (`metadata.webchat_tema`). Ausente ou `{}` = sem tema. */
  tema?: TemaDoChat;
  controlador: { razaoSocial: string | null; politicaUrl: string | null };
  origens: string[];
}

export interface JanelaMontada {
  html: string;
  csp: string;
}

/** Mesma forma de `config.ts`: https com host e porta opcional, ou loopback em http. */
const ORIGEM_HTTPS =
  /^https:\/\/[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/i;
const ORIGEM_LOCALHOST = /^http:\/\/localhost(:[0-9]{1,5})?$/i;
const HEX = /^#[0-9a-fA-F]{6}$/;
const POLITICA_HTTP = /^https?:\/\/\S+$/i;
const LOGO_SEGURO = /^(https:\/\/\S+|\/(?!\/)\S*)$/;

/**
 * As fontes que a janela pode usar além da do sistema. Os arquivos moram em
 * `public/webchat-fontes/` e saem da mesma origem da janela: nenhum pedido a terceiro (nada de
 * Google Fonts), então abrir o chat não conta a ninguém de fora que o visitante passou ali.
 * A faixa é a do recorte latino dos arquivos; letra fora dela cai na fonte do sistema.
 */
const FONTES_PROPRIAS = {
  sora: { familia: "Webchat Sora", arquivo: "/webchat-fontes/sora-100-800-latin.woff2", pesos: "100 800" },
  inter: { familia: "Webchat Inter", arquivo: "/webchat-fontes/inter-100-900-latin.woff2", pesos: "100 900" },
} as const;

const FAIXA_LATINA =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, " +
  "U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

export type FonteDaJanela = "sistema" | keyof typeof FONTES_PROPRIAS;

/** O tema da janela, já resolvido. `null` = sem tema: a janela de sempre. */
export interface TemaDaJanela {
  /** A cor secundária configurada, ou `null` para usar a `cor`. */
  corSecundaria: string | null;
  fonte: FonteDaJanela;
  online: boolean;
  /** Avatar grande no cabeçalho e bloco de boas-vindas. Só vale com `avatar_url` preenchida. */
  avatarGrande: boolean;
}

/**
 * O tema que a conexão pede, ou `null` quando ela não pede nenhum. A configuração entra só
 * pelo `avatar_url`, que mora nela. "Pedir" é ter valor que
 * muda alguma coisa: `cor_secundaria: ""`, `fonte: "sistema"`, `mostrar_online: false` e
 * `avatar_tamanho: "normal"` são o jeito de TIRAR o tema pela tela, e voltam a janela ao que era.
 * Avatar grande sem `avatar_url` não tem o que aumentar: não conta.
 */
export function temaDaJanela(config: ConfiguracaoDoChat, tema: TemaDoChat): TemaDaJanela | null {
  const corSecundaria =
    typeof tema.cor_secundaria === "string" && HEX.test(tema.cor_secundaria) ? tema.cor_secundaria : null;
  const fonte: FonteDaJanela = tema.fonte === "sora" || tema.fonte === "inter" ? tema.fonte : "sistema";
  const online = tema.mostrar_online === true;
  const avatarGrande =
    tema.avatar_tamanho === "grande" && typeof config.avatar_url === "string" && config.avatar_url !== "";
  if (corSecundaria === null && fonte === "sistema" && !online && !avatarGrande) return null;
  return { corSecundaria, fonte, online, avatarGrande };
}

/**
 * As origens que são de fato origens. Descarta tudo que não bate a forma: caminho, espaço,
 * `;` (que abriria outra diretiva da CSP), esquema que não seja https ou loopback. Mantém a
 * ordem e tira duplicatas.
 */
export function origensValidas(origens: readonly string[]): string[] {
  const vistas = new Set<string>();
  for (const origem of origens) {
    if (typeof origem !== "string") continue;
    if (ORIGEM_HTTPS.test(origem) || ORIGEM_LOCALHOST.test(origem)) vistas.add(origem);
  }
  return [...vistas];
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escaparHtml(texto: string): string {
  return texto.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** JSON que não consegue fechar uma tag `<script>`: `<`, `>` e `&` viram escapes Unicode. */
function jsonSeguro(valor: unknown): string {
  return JSON.stringify(valor)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function politicaProvedora(url: string | null): string | null {
  return url !== null && POLITICA_HTTP.test(url) ? url : null;
}

function montarCsp(origens: string[], comFontePropria: boolean): string {
  const ancestrais = origens.length > 0 ? origens.join(" ") : "'none'";
  return [
    `frame-ancestors ${ancestrais}`,
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "default-src 'self'",
    "connect-src 'self'",
    // `https:` cobre a URL assinada do Storage, de onde vem a imagem que o atendente ou a IA
    // manda na conversa (o anexo do evento). Sem ela a imagem não desenha na janela.
    "img-src 'self' https: data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    // Só com fonte própria escolhida. O `default-src 'self'` já deixaria a fonte da mesma origem
    // passar; a diretiva explícita prende a regra à fonte: afrouxar o padrão um dia não abre
    // fonte de terceiro de carona.
    ...(comFontePropria ? ["font-src 'self'"] : []),
  ].join("; ");
}

const ESTILO = `
html, body { margin: 0; height: 100%; background: #fff; color: #1f2937;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
#webchat-app { display: flex; flex-direction: column; height: 100%; }
.cabecalho { display: flex; align-items: center; gap: .6rem; padding: .7rem .9rem;
  background: var(--cor); color: var(--cor-texto); }
.cabecalho .logo { height: 28px; width: auto; }
.cabecalho .marca { display: flex; flex-direction: column; line-height: 1.2; }
.cabecalho .marca span { font-size: .85rem; opacity: .9; }
.mensagens { flex: 1; overflow-y: auto; padding: .8rem; display: flex; flex-direction: column; gap: .5rem; }
.rodape { border-top: 1px solid #e5e7eb; padding: .6rem .8rem; }
.aviso { margin: 0 0 .5rem; font-size: .75rem; color: #4b5563; }
.aviso a { color: inherit; }
.entrada { display: flex; gap: .5rem; }
.entrada textarea { flex: 1; min-width: 0; padding: .55rem .7rem; border: 1px solid #d1d5db;
  border-radius: 8px; font: inherit; resize: none; }
.entrada button { padding: .55rem .9rem; border: 0; border-radius: 8px; background: var(--cor);
  color: var(--cor-texto); font: inherit; cursor: pointer; }
.entrada textarea:focus, .coleta input:focus { outline: 2px solid var(--cor); outline-offset: 1px;
  border-color: var(--cor); }
.coleta > div { display: flex; flex-direction: column; gap: .25rem; }
.coleta label { font-size: .8rem; font-weight: 500; color: #374151; }
.coleta input { box-sizing: border-box; width: 100%; padding: .55rem .7rem; border: 1px solid #d1d5db;
  border-radius: 8px; font: inherit; color: inherit; background: #fff; }
.coleta input[aria-invalid="true"] { border-color: #b91c1c; }
.coleta span[role="alert"]:empty { display: none; }
`;

/**
 * O que o tema acrescenta à folha. Só entra no HTML quando há tema. As cores dos balões e dos
 * botões que nascem no script (`webchat-janela.js`) são postas por ele, lendo `--cor-2`.
 */
const ESTILO_DO_TEMA = `
html.tema body { color: #111827; }
.tema .cabecalho { position: relative; z-index: 1; box-sizing: border-box; min-height: 64px; gap: .75rem;
  padding: .85rem 1rem; box-shadow: 0 1px 6px rgba(0, 0, 0, .14); }
.tema .cabecalho .marca strong { font-size: 1.02rem; }
.tema .cabecalho .status { display: flex; align-items: center; gap: .35rem; }
.tema .cabecalho .online { display: inline-block; width: 8px; height: 8px; border-radius: 50%;
  background: #22c55e; box-shadow: 0 0 0 2px rgba(255, 255, 255, .55); }
.tema .mensagens { padding: 1rem; gap: .6rem; background: #f6f7f9; }
.tema .mensagens .msg { line-height: 1.4; }
.tema .rodape { border-top: 0; padding: .7rem .9rem .8rem; box-shadow: 0 -1px 6px rgba(0, 0, 0, .06); }
.tema .entrada { align-items: flex-end; }
.tema .entrada textarea { box-sizing: border-box; min-height: 40px; padding: .6rem 1rem; border-radius: 22px;
  background: #f6f7f9; }
.tema .entrada button { flex: none; display: flex; align-items: center; justify-content: center;
  width: 40px; height: 40px; padding: 0; border-radius: 50%; background: var(--cor-2); color: var(--cor-2-texto); }
.tema .entrada button svg { width: 20px; height: 20px; }
.tema .entrada button:disabled { opacity: .6; cursor: default; }
.tema .entrada button:focus-visible { outline: 2px solid var(--cor-2); outline-offset: 2px; }
.tema .coleta input { border-radius: 12px; }
`;

function estiloDaFonte(fonte: FonteDaJanela): string {
  if (fonte === "sistema") return "";
  const f = FONTES_PROPRIAS[fonte];
  return `
@font-face { font-family: "${f.familia}"; font-style: normal; font-weight: ${f.pesos}; font-display: swap;
  src: url("${f.arquivo}") format("woff2"); unicode-range: ${FAIXA_LATINA}; }
html.tema, html.tema body { font-family: "${f.familia}", system-ui, -apple-system, "Segoe UI", sans-serif; }
`;
}

/** Monta a janela. `csp` vai no cabeçalho da resposta; `html` é o corpo. */
export function montarJanela(entrada: EntradaDaJanela): JanelaMontada {
  const { chave, marca, config, controlador } = entrada;
  const origens = origensValidas(entrada.origens);

  const titulo = config.titulo ?? marca.nome;
  // A cor da configuração do chat sobrepõe a da marca quando é um hex válido. Sem ela, vale a
  // marca. Com cor da configuração, o texto sobre o botão é calculado (contraste); sem ela, é o
  // `accentFg` da marca, que já vem calculado.
  const corDaConfig = config.cor !== undefined && HEX.test(config.cor) ? config.cor : null;
  const cor = corDaConfig ?? (HEX.test(marca.accent) ? marca.accent : "#000000");
  const corTexto =
    corDaConfig !== null
      ? melhorFrenteSobre(corDaConfig)
      : HEX.test(marca.accentFg)
        ? marca.accentFg
        : "#ffffff";
  const politica = politicaProvedora(controlador.politicaUrl);
  const nomeDoControlador = controlador.razaoSocial ?? marca.nome;

  // Tema: sem ele, nada abaixo acrescenta um byte ao HTML. A cor secundária cai na `cor` quando
  // não foi configurada, e o texto sobre ela sai pelo contraste, como o da `cor`.
  const temaDoCanal = entrada.tema ?? {};
  const tema = temaDaJanela(config, temaDoCanal);
  const cor2 = tema?.corSecundaria ?? cor;
  const cor2Texto = tema?.corSecundaria ? melhorFrenteSobre(tema.corSecundaria) : corTexto;
  const variaveis =
    `--cor: ${cor}; --cor-texto: ${corTexto}` +
    (tema ? `; --cor-2: ${cor2}; --cor-2-texto: ${cor2Texto}` : "");
  const classes = tema ? ` class="tema${tema.fonte !== "sistema" ? ` fonte-${tema.fonte}` : ""}"` : "";
  const estilo = tema ? ESTILO + ESTILO_DO_TEMA + estiloDaFonte(tema.fonte) : ESTILO;
  const status = tema?.online
    ? '<span class="status"><i class="online" aria-hidden="true"></i>Online</span>'
    : "";
  // Com tema, o botão de enviar é um ícone: o nome dele vem do aria-label, e o desenho é
  // decorativo. Sem tema, o botão escrito "Enviar" de sempre.
  const botaoDeEnviar = tema
    ? '<button id="webchat-enviar" type="submit" aria-label="Enviar">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3 10.2l11 1.8-11 1.8z"/></svg></button>'
    : '<button id="webchat-enviar" type="submit">Enviar</button>';

  const logo =
    marca.logoUrl !== null && LOGO_SEGURO.test(marca.logoUrl)
      ? `<img class="logo" src="${escaparHtml(marca.logoUrl)}" alt="">`
      : "";

  const linkDaPolitica = politica
    ? ` <a href="${escaparHtml(politica)}" target="_blank" rel="noopener noreferrer">Política de privacidade</a>`
    : "";
  const aviso =
    `Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por ` +
    `<strong>${escaparHtml(nomeDoControlador)}</strong>.${linkDaPolitica}`;

  // A configuração que o script da janela lê. Campo de coleta ausente vale `opcional`, como na F1.
  const dados = {
    chave,
    titulo,
    saudacao: config.saudacao ?? null,
    cor,
    coleta: {
      nome: config.coleta?.nome ?? "opcional",
      telefone: config.coleta?.telefone ?? "opcional",
      email: config.coleta?.email ?? "opcional",
    },
    versaoDoAviso: TEXTO_DO_AVISO_VERSAO,
    controlador: { razaoSocial: controlador.razaoSocial, politicaUrl: politica },
    // Ajustes da janela (Tarefa 10a): valores com padrao quando ausentes.
    avatar: config.avatar_url || null,
    autoAbrirSegundos: config.auto_abrir_segundos ?? 0,
    som: config.som ?? false,
    respostasRapidas: config.respostas_rapidas ?? [],
    // Só os rótulos: o texto da abertura e o agente ficam no servidor.
    aberturas: (config.aberturas ?? []).map((a) => a.botao),
    // Só com tema: é por este campo que o script sabe que deve desenhar os balões do tema.
    ...(tema ? { tema: { online: tema.online, avatarGrande: tema.avatarGrande } } : {}),
    // Só quando ligado: sem o campo, a janela não mostra o indicador de digitação.
    ...(temaDoCanal.mostrar_digitando === true ? { digitando: true } : {}),
  };

  const html = `<!doctype html>
<html lang="pt-BR"${classes} style="${variaveis}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escaparHtml(titulo)}</title>
<style>${estilo}</style>
</head>
<body>
<div id="webchat-app">
<header class="cabecalho">
${logo}
<div class="marca"><strong>${escaparHtml(marca.nome)}</strong><span>${escaparHtml(titulo)}</span>${status}</div>
</header>
<main id="webchat-mensagens" class="mensagens" aria-live="polite"></main>
<footer class="rodape">
<p class="aviso">${aviso}</p>
<form id="webchat-form" class="entrada">
<textarea id="webchat-texto" rows="1" maxlength="2000" autocomplete="off" placeholder="Digite sua mensagem" aria-label="Mensagem"></textarea>
${botaoDeEnviar}
</form>
</footer>
</div>
<script type="application/json" id="webchat-config">${jsonSeguro(dados)}</script>
<script src="/webchat-janela.js" defer></script>
</body>
</html>
`;

  return { html, csp: montarCsp(origens, tema !== null && tema.fonte !== "sistema") };
}

/**
 * A página que `GET /chat/<chave>` devolve quando a janela não abre (chave que não existe, conexão
 * arquivada, organização suspensa, módulo desligado, chat pausado, limite de aberturas ou erro).
 * É HTML, e não o JSON de erro da API: o visitante vê isto dentro do quadro. Sem dado de nenhuma
 * organização e sem diferença entre os casos, para a janela não dizer por que não abriu.
 */
export const PAGINA_INDISPONIVEL =
  '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat indisponível</title>' +
  "<style>body{font:14px/1.4 system-ui,sans-serif;margin:0;padding:24px;color:#444;text-align:center}</style>" +
  "</head><body><p>Chat indisponível.</p></body></html>";
