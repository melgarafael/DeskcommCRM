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
import { melhorFrenteSobre, razaoDeContraste } from "@/lib/branding/contraste";
import type { MarcaDeSaida } from "@/lib/branding/saida";

import { textoFixoSobreCor } from "./texto-sobre-cor";
import { TEXTO_DO_AVISO_VERSAO, type ConfiguracaoDoChat, type IconeDeAtalho, type TemaDoChat } from "./config";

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
/** Um atalho da boas-vindas, como vai para a janela. */
export interface AtalhoDaJanela {
  rotulo: string;
  icone: IconeDeAtalho;
  secundario: boolean;
  /** A segunda linha do cartão. Só existe quando a configuração a traz. */
  descricao?: string;
  /**
   * O atalho tem resposta pronta. Só o sinal vai para a página (a janela manda o índice no
   * clique); o texto da resposta fica no servidor. Só existe quando a configuração a traz.
   */
  comResposta?: true;
}

/** O tema da janela, já resolvido. `null` = sem tema: a janela de sempre. */
export interface TemaDaJanela {
  /** A cor secundária configurada, ou `null` para usar a `cor`. */
  corSecundaria: string | null;
  fonte: FonteDaJanela;
  online: boolean;
  /** Avatar grande no cabeçalho e na boas-vindas. Só vale com `avatar_url` preenchida. */
  avatarGrande: boolean;
  subtitulo: string | null;
  boasVindasTitulo: string | null;
  placeholder: string | null;
  atalhos: AtalhoDaJanela[];
  /**
   * Sem passo de aceite: pedido pelo tema E com a coleta inicial toda oculta. Com qualquer
   * campo de coleta à vista, é `false` e o passo de sempre continua.
   */
  aceiteAoEnviar: boolean;
}

function textoDoTema(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor.trim() : null;
}

/**
 * O tema que a conexão pede, ou `null` quando ela não pede nenhum. A configuração entra pelo
 * `avatar_url` e pela coleta, que moram nela. "Pedir" é ter valor que muda alguma coisa:
 * `cor_secundaria: ""`, `fonte: "sistema"`, `mostrar_online: false`, `avatar_tamanho: "normal"`,
 * texto em branco, lista de atalhos vazia e `aceite_ao_enviar: false` são o jeito de TIRAR o
 * tema pela tela, e voltam a janela ao que era. Avatar grande sem `avatar_url` não tem o que
 * aumentar: não conta. A bolha (`bolha`) e o indicador de digitação não são tema da janela.
 */
export function temaDaJanela(config: ConfiguracaoDoChat, tema: TemaDoChat): TemaDaJanela | null {
  const corSecundaria =
    typeof tema.cor_secundaria === "string" && HEX.test(tema.cor_secundaria) ? tema.cor_secundaria : null;
  const fonte: FonteDaJanela = tema.fonte === "sora" || tema.fonte === "inter" ? tema.fonte : "sistema";
  const online = tema.mostrar_online === true;
  const avatarGrande =
    tema.avatar_tamanho === "grande" && typeof config.avatar_url === "string" && config.avatar_url !== "";
  const subtitulo = textoDoTema(tema.subtitulo);
  const boasVindasTitulo = textoDoTema(tema.boas_vindas_titulo);
  const placeholder = textoDoTema(tema.placeholder);
  const atalhos: AtalhoDaJanela[] = (Array.isArray(tema.atalhos) ? tema.atalhos : []).map((a) => ({
    rotulo: a.rotulo,
    icone: a.icone,
    secundario: a.secundario === true,
    ...(typeof a.descricao === "string" && a.descricao.trim() !== "" ? { descricao: a.descricao.trim() } : {}),
    ...(typeof a.resposta === "string" && a.resposta.trim() !== "" ? { comResposta: true as const } : {}),
  }));
  const pediuAceiteAoEnviar = tema.aceite_ao_enviar === true;
  if (
    corSecundaria === null &&
    fonte === "sistema" &&
    !online &&
    !avatarGrande &&
    subtitulo === null &&
    boasVindasTitulo === null &&
    placeholder === null &&
    atalhos.length === 0 &&
    !pediuAceiteAoEnviar
  ) {
    return null;
  }
  const temAberturas = Array.isArray(config.aberturas) && config.aberturas.length > 0;
  const coletaOculta =
    config.coleta?.nome === "oculto" && config.coleta?.telefone === "oculto" && config.coleta?.email === "oculto";
  return {
    corSecundaria,
    fonte,
    online,
    avatarGrande,
    subtitulo,
    boasVindasTitulo,
    placeholder,
    atalhos,
    // Com aberturas pelo botão o campo de texto fica escondido até o clique num agente: sem o
    // passo de aceite a primeira tela ficaria sem ação. O passo continua.
    aceiteAoEnviar: pediuAceiteAoEnviar && coletaOculta && !temAberturas,
  };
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
 * A folha da janela COM tema. Só entra no HTML quando há tema. O script (`webchat-janela.js`)
 * cria os elementos com estas classes e, com tema, não põe estilo embutido neles: é aqui que
 * mora o desenho, inclusive o que estilo embutido não alcança (hover, foco, pseudo-elemento).
 *
 * As cores vêm das variáveis de `variaveisDoTema`; os tons neutros (tinta, cinza, fundo, linha)
 * são fixos. O último bloco desliga animação e transição para quem pediu menos movimento.
 */
const ESTILO_DO_TEMA = `
.tema *, .tema *::before, .tema *::after { box-sizing: border-box; }
html.tema body { color: #15203b; background: #f3f6fc; }
.tema #webchat-app { background: #f3f6fc; }
.tema svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2;
  stroke-linecap: round; stroke-linejoin: round; }
.tema button:focus-visible, .tema a:focus-visible { outline: 3px solid var(--cor-tinta); outline-offset: 2px; }

.tema .cabecalho { position: relative; flex: none; gap: 12px; padding: 16px 16px 26px;
  background: radial-gradient(260px 140px at 88% -20%, rgba(var(--cor-2-rgb), .55), transparent 70%),
    linear-gradient(135deg, var(--cor), var(--cor-b)); }
.tema .cabecalho::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 18px;
  background: #f3f6fc; border-radius: 18px 18px 0 0; }
.tema .cabecalho .marca { flex: 1; min-width: 0; }
.tema .cabecalho .marca strong { overflow: hidden; font-size: 1.12rem; font-weight: 600; letter-spacing: -.01em;
  text-overflow: ellipsis; white-space: nowrap; }
.tema .cabecalho .marca span { margin-top: 2px; overflow: hidden; font-size: .76rem; opacity: .85;
  text-overflow: ellipsis; white-space: nowrap; }
.tema .online { display: inline-block; flex: none; width: 9px; height: 9px; border-radius: 50%; background: #35e06f; }
.tema .status .online { margin-right: .35rem; }
.tema .avatar { position: relative; flex: none; width: 44px; height: 44px; border-radius: 50%;
  border: 3px solid rgba(255, 255, 255, .9); background: linear-gradient(145deg, var(--cor-2-clara), var(--cor-2)); }
.tema .avatar img { position: absolute; left: 0; bottom: 0; width: 100%; height: 100%; border-radius: 50%;
  object-fit: cover; }
.tema .avatar-grande { width: 58px; height: 58px; }
.tema .avatar-grande img { left: -2px; width: calc(100% + 4px); height: calc(100% + 8px);
  border-radius: 0 0 32px 32px; object-fit: contain; object-position: center bottom; }
.tema .avatar .online { position: absolute; right: 0; bottom: 1px; width: 13px; height: 13px;
  border: 2.5px solid var(--cor); }
.tema .acoes { position: relative; display: flex; flex: none; gap: 4px; margin-left: auto; }
.tema .acoes button { display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: 0;
  border-radius: 10px; background: rgba(255, 255, 255, .14); color: inherit; cursor: pointer; }
.tema .acoes button:hover { background: rgba(255, 255, 255, .26); }
.tema .acoes button:focus-visible { outline-color: var(--cor-texto); }

.tema .confirmar { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 14px 8px;
  padding: 10px 12px; border: 1px solid #e3e8f3; border-radius: 14px; background: #fff; font-size: .82rem; }
.tema .confirmar span { flex: 1; min-width: 8rem; }
.tema .confirmar button { padding: 6px 12px; border: 1.5px solid var(--cor-tinta); border-radius: 10px;
  background: #fff; color: var(--cor-tinta); font: inherit; font-size: .8rem; font-weight: 600; cursor: pointer; }
.tema .confirmar .confirmar-sim { background: var(--cor-tinta); color: #fff; }

.tema .mensagens { gap: 8px; padding: 4px 14px 12px; scroll-behavior: smooth; }
.tema .boas-vindas { padding: 6px 8px 4px; text-align: center; }
.tema .boas-vindas .grande { position: relative; display: block; width: 104px; height: 104px; margin: 6px auto 0;
  border-radius: 50%; background: linear-gradient(145deg, var(--cor-2-suave), var(--cor-2-suave-b)); }
.tema .boas-vindas .grande img { position: absolute; left: -6px; bottom: 0; width: calc(100% + 12px);
  height: calc(100% + 16px); border-radius: 0 0 56px 56px; object-fit: contain; object-position: center bottom; }
.tema .boas-vindas-titulo { margin: 12px 0 4px; font-size: 1.08rem; font-weight: 700; letter-spacing: -.01em; }
.tema .boas-vindas-texto { margin: 0; color: #5b6781; font-size: .86rem; line-height: 1.5; white-space: pre-wrap;
  overflow-wrap: anywhere; }
.tema .boas-vindas-texto a { color: var(--cor-tinta); font-weight: 600; }
.tema .atalhos { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 6px; }
.tema .atalho { display: flex; align-items: center; gap: 9px; min-width: 0; padding: 10px 11px;
  border: 1px solid #e3e8f3; border-radius: 14px; background: #fff; color: #15203b; font: inherit; font-size: .8rem;
  font-weight: 500; line-height: 1.25; text-align: left; overflow-wrap: anywhere; cursor: pointer;
  transition: transform .15s, border-color .15s, box-shadow .15s; }
.tema .atalho:hover:not(:disabled) { transform: translateY(-2px); border-color: var(--cor-2);
  box-shadow: 0 8px 18px -10px rgba(var(--cor-2-rgb), .7); }
.tema .atalho-icone { display: grid; flex: none; place-items: center; width: 32px; height: 32px;
  border-radius: 10px; background: var(--cor-2-suave); color: var(--cor-2-icone); }
.tema .atalho-textos { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tema .atalho-descricao { color: #5b6781; font-size: .7rem; font-weight: 400; line-height: 1.3; }
.tema .atalho-secundario { grid-column: 1 / -1; justify-content: center; border-style: dashed; background: none;
  color: #5b6781; font-weight: 400; text-align: center; }
.tema .atalho:disabled, .tema .opcao:disabled { opacity: .6; cursor: default; }

.tema .fila { display: flex; align-items: flex-end; gap: 8px; max-width: 100%; animation: webchat-sobe .28s both; }
.tema .fila-visitante { justify-content: flex-end; }
.tema .mini { flex: none; width: 30px; height: 30px; overflow: hidden; border-radius: 50%;
  background: linear-gradient(145deg, var(--cor-2-clara), var(--cor-2)); }
.tema .mini img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: center 10%; }
.tema .mini-grande img { transform: scale(1.5); transform-origin: center 10%; }
.tema .msg { max-width: 82%; padding: 10px 13px; border-radius: 18px 18px 18px 6px; background: #fff;
  box-shadow: 0 1px 2px rgba(21, 32, 59, .06), 0 6px 16px -10px rgba(21, 32, 59, .25); color: #15203b;
  font-size: .87rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.tema .msg p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.tema .msg a { color: var(--cor-tinta); font-weight: 600; }
.tema .msg-visitante { border-radius: 18px 18px 6px 18px;
  background: linear-gradient(135deg, var(--cor-2), var(--cor-2-escura)); box-shadow: none; color: var(--cor-2-texto); }
.tema .msg-visitante a { color: inherit; }
.tema .msg-hora { display: none; }
.tema .msg-estado { display: block; margin-top: 2px; font-size: .68rem; text-align: right; }
.tema .msg-imagem { display: block; max-width: 100%; max-height: 240px; border-radius: 10px; }
.tema .msg-digitando { display: flex; align-items: center; gap: 4px; padding: 13px 14px; }
.tema .msg-digitando-ponto { width: 7px; height: 7px; border-radius: 50%; background: #aab4cb; }
.tema .msg-digitando-texto { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0);
  white-space: nowrap; }
.tema .opcoes { display: flex; flex-wrap: wrap; gap: 7px; margin: 0 0 2px; animation: webchat-sobe .3s .05s both; }
.tema .com-mini { margin-left: 38px; }
.tema .opcao { padding: 7px 14px; border: 1.5px solid var(--cor-tinta); border-radius: 99px; background: #fff;
  color: var(--cor-tinta); font: inherit; font-size: .82rem; font-weight: 500; text-align: left;
  overflow-wrap: anywhere; cursor: pointer; transition: background .15s, color .15s; }
.tema .opcao:hover:not(:disabled), .tema .opcao:focus-visible { background: var(--cor-tinta); color: #fff; }
.tema .cartao { display: flex; align-items: center; gap: 10px; padding: 12px; border: 1px solid #e3e8f3;
  border-radius: 16px; background: #fff; animation: webchat-sobe .3s both; }
.tema .cartao-texto { flex: 1; min-width: 0; overflow: hidden; color: #5b6781; font-size: .8rem; line-height: 1.35;
  text-overflow: ellipsis; white-space: nowrap; }
.tema .cartao-texto b { display: block; overflow: hidden; color: #15203b; font-size: .88rem; text-overflow: ellipsis; }
.tema .cartao-botao { flex: none; padding: 8px 12px; border-radius: 10px; background: var(--cor);
  color: var(--cor-texto); font-size: .8rem; font-weight: 600; text-decoration: none; }
.tema .cartao-whatsapp { background: #087a2f; color: #fff; }

.tema .rodape { flex: none; padding: 8px 12px 10px; border-top: 1px solid #e3e8f3; background: #fff;
  box-shadow: none; }
.tema .entrada { align-items: flex-end; gap: 8px; padding: 5px 5px 5px 14px; border: 1.5px solid transparent;
  border-radius: 18px; background: #f3f6fc; transition: border-color .15s; }
.tema .entrada:focus-within { border-color: var(--cor-tinta); }
.tema .entrada textarea { max-height: 90px; padding: 8px 0; border: 0; border-radius: 0; outline: none;
  background: none; color: inherit; font-size: .88rem; }
.tema .entrada textarea:focus { border: 0; outline: none; }
.tema .entrada button { display: grid; flex: none; place-items: center; width: 38px; height: 38px; padding: 0;
  border: 0; border-radius: 13px; background: var(--cor-2); color: var(--cor-2-texto); cursor: pointer; }
.tema .entrada button:hover:not(:disabled) { background: var(--cor-2-escura); }
.tema .entrada button:disabled { opacity: .6; cursor: default; }
.tema .rodape .aviso { margin: 6px 0 0; color: #5b6781; font-size: .66rem; text-align: center; }
.tema .passo .aviso { color: #5b6781; font-size: .8rem; }

@keyframes webchat-sobe { from { opacity: 0; transform: translateY(8px); } }
@media (prefers-reduced-motion: reduce) {
  .tema *, .tema *::before, .tema *::after { animation: none !important; transition: none !important;
    scroll-behavior: auto !important; }
}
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

function logoDaMarca(marca: MarcaDeSaida): string {
  return marca.logoUrl !== null && LOGO_SEGURO.test(marca.logoUrl)
    ? `<img class="logo" src="${escaparHtml(marca.logoUrl)}" alt="">`
    : "";
}

/** Mistura duas cores `#rrggbb`: `quanto` 0 devolve a primeira, 1 devolve a segunda. */
function misturar(cor: string, com: string, quanto: number): string {
  const canal = (hex: string, i: number): number => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return (
    "#" +
    [0, 1, 2]
      .map((i) => Math.round(canal(cor, i) * (1 - quanto) + canal(com, i) * quanto))
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}

/** Tons fixos da janela com tema. Não são campos: o tema só escolhe a `cor` e a `cor_secundaria`. */
const TINTA = "#15203b";
const BRANCO = "#ffffff";
const PRETO = "#000000";

/**
 * As variáveis de cor que a folha do tema usa, todas derivadas da `cor` e da cor secundária.
 * O que é TEXTO passa pelo contraste: a cor que escreve sobre branco (`--cor-tinta`: links,
 * pílulas de opção) só é a `cor` se ela for legível ali, e o ícone do atalho só usa o tom
 * escuro da secundária se ele se destacar do fundo suave. Senão, vale a tinta escura.
 */
function variaveisDoTema(cor: string, cor2: string, cor2Texto: string): string {
  const cor2Escura = misturar(cor2, PRETO, 0.2);
  const cor2Suave = misturar(cor2, BRANCO, 0.88);
  const canais = [0, 1, 2].map((i) => parseInt(cor2.slice(1 + i * 2, 3 + i * 2), 16)).join(", ");
  return [
    `--cor-b: ${misturar(cor, BRANCO, 0.16)}`,
    `--cor-tinta: ${razaoDeContraste(cor, BRANCO) >= 4.5 ? cor : TINTA}`,
    `--cor-2: ${cor2}`,
    `--cor-2-texto: ${cor2Texto}`,
    `--cor-2-escura: ${cor2Escura}`,
    `--cor-2-clara: ${misturar(cor2, BRANCO, 0.35)}`,
    `--cor-2-suave: ${cor2Suave}`,
    `--cor-2-suave-b: ${misturar(cor2, BRANCO, 0.7)}`,
    `--cor-2-icone: ${razaoDeContraste(cor2Escura, cor2Suave) >= 3 ? cor2Escura : TINTA}`,
    `--cor-2-rgb: ${canais}`,
  ].join("; ");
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
  // O texto sobre a cor secundária: a escolha do tema (`texto_sobre_cor`), ou o contraste.
  const cor2Texto =
    textoFixoSobreCor(temaDoCanal.texto_sobre_cor) ??
    (tema?.corSecundaria ? melhorFrenteSobre(tema.corSecundaria) : corTexto);
  const variaveis =
    `--cor: ${cor}; --cor-texto: ${corTexto}` + (tema ? `; ${variaveisDoTema(cor, cor2, cor2Texto)}` : "");
  const classes = tema ? ` class="tema${tema.fonte !== "sistema" ? ` fonte-${tema.fonte}` : ""}"` : "";
  const estilo = tema ? ESTILO + ESTILO_DO_TEMA + estiloDaFonte(tema.fonte) : ESTILO;
  const temAvatar = typeof config.avatar_url === "string" && config.avatar_url !== "";
  // A linha debaixo do título. Com subtítulo, é ele. Sem subtítulo e com `mostrar_online`, é
  // "Online" (que a janela esconde fora do horário). O ponto verde vai SOBRE o avatar, posto
  // pelo script; sem avatar, vai aqui, ao lado do texto.
  const ponto = tema?.online && !temAvatar ? '<i class="online" aria-hidden="true"></i>' : "";
  const status =
    tema?.subtitulo != null
      ? `<span class="status">${ponto}${escaparHtml(tema.subtitulo)}</span>`
      : tema?.online
        ? `<span class="status status-automatico">${ponto}Online</span>`
        : "";
  // Com tema, o botão de enviar é um ícone: o nome dele vem do aria-label, e o desenho é
  // decorativo. Sem tema, o botão escrito "Enviar" de sempre.
  const botaoDeEnviar = tema
    ? '<button id="webchat-enviar" type="submit" aria-label="Enviar">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path d="M5 12h14M13 6l6 6-6 6"/></svg></button>'
    : '<button id="webchat-enviar" type="submit">Enviar</button>';
  const placeholder = tema?.placeholder ?? "Digite sua mensagem";
  // Com tema, o cabeçalho é do CHAT (título e subtítulo), e não da marca da instalação: quem
  // conversa no site do cliente não precisa ler o nome de quem hospeda o CRM. O nome do
  // controlador no aviso de privacidade não muda.
  const cabecalho = tema
    ? `<div class="marca"><strong>${escaparHtml(titulo)}</strong>${status}</div>`
    : `${logoDaMarca(marca)}
<div class="marca"><strong>${escaparHtml(marca.nome)}</strong><span>${escaparHtml(titulo)}</span></div>`;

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
    ...(tema
      ? {
          tema: {
            online: tema.online,
            avatarGrande: tema.avatarGrande,
            boasVindasTitulo: tema.boasVindasTitulo,
            atalhos: tema.atalhos,
            aceiteAoEnviar: tema.aceiteAoEnviar,
            // O nome que o aviso de privacidade mostra. Sem tema o script o lê do cabeçalho
            // (que mostra a marca); com tema o cabeçalho mostra o título do chat, então vai aqui.
            nomeDoControlador,
          },
        }
      : {}),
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
${cabecalho}
</header>
<main id="webchat-mensagens" class="mensagens" aria-live="polite"></main>
<footer class="rodape">
<p class="aviso">${aviso}</p>
<form id="webchat-form" class="entrada">
<textarea id="webchat-texto" rows="1" maxlength="2000" autocomplete="off" placeholder="${escaparHtml(placeholder)}" aria-label="Mensagem"></textarea>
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
