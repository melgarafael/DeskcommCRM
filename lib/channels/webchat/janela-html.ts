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
 */
import { melhorFrenteSobre } from "@/lib/branding/contraste";
import type { MarcaDeSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { idiomaVisivelPorCodigo } from "@/lib/i18n/registro";
import { PAIS_PADRAO, type CodigoDePais } from "@/lib/legal/perfil-do-pais";

import { TEXTO_DO_AVISO_VERSAO, type ConfiguracaoDoChat } from "./config";
import { paletaDaJanela, variaveisDaPaleta } from "./paleta-da-janela";
import { textosDoScriptDaJanela } from "./textos-da-janela";

export interface EntradaDaJanela {
  chave: string;
  marca: MarcaDeSaida;
  config: ConfiguracaoDoChat;
  controlador: { razaoSocial: string | null; politicaUrl: string | null };
  origens: string[];
  /** O idioma da organização (`organizations.locale`). Ausente: português do Brasil. */
  idioma?: Idioma;
  /** O país da organização (`perfilDaOrganizacao(...).codigo`). Ausente: Brasil, como a coluna vazia. */
  pais?: CodigoDePais;
  /** A folha personalizada JÁ validada (`folhaDaJanela`). Nunca o texto cru da configuração. */
  folha?: string | null;
  /** A chave pública do Turnstile. Ausente ou nula: verificação humana desligada. */
  chaveDaVerificacao?: string | null;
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

/** De onde o desafio da verificação humana carrega. Só entra na CSP com ela ligada. */
const ORIGEM_DO_DESAFIO = "https://challenges.cloudflare.com";

function montarCsp(origens: string[], comVerificacao: boolean): string {
  const ancestrais = origens.length > 0 ? origens.join(" ") : "'none'";
  return [
    `frame-ancestors ${ancestrais}`,
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "default-src 'self'",
    "connect-src 'self'",
    "img-src 'self' https: data:",
    "style-src 'self' 'unsafe-inline'",
    comVerificacao ? `script-src 'self' ${ORIGEM_DO_DESAFIO}` : "script-src 'self'",
    ...(comVerificacao ? [`frame-src ${ORIGEM_DO_DESAFIO}`] : []),
  ].join("; ");
}

const ESTILO = `
html, body { margin: 0; height: 100%; background: var(--fundo); color: var(--texto);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
#webchat-app { display: flex; flex-direction: column; height: 100%; }
.cabecalho { display: flex; align-items: center; gap: .6rem; padding: 1rem;
  background: var(--cor); color: var(--cor-texto); }
.cabecalho .logo { height: 28px; width: auto; }
.cabecalho .marca { display: flex; flex-direction: column; line-height: 1.2; }
.cabecalho .marca span { font-size: .85rem; opacity: .9; }
.cabecalho .marca .so-leitor { position: absolute; width: 1px; height: 1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap; }
.cabecalho .marca .so-leitor + span { font-size: 1rem; font-weight: 600; opacity: 1; }
.mensagens { flex: 1; overflow-y: auto; padding: .8rem; display: flex; flex-direction: column; gap: .5rem; }
.msg-visitante, .msg-atendente { border-radius: 10px; }
.msg-visitante { background: var(--cor); color: var(--cor-texto); }
.msg-atendente { background: var(--balao); color: var(--balao-texto); }
.msg-hora, .msg-estado { font-size: .7rem; }
.msg-atendente .msg-hora { color: var(--balao-suave); }
.msg-link { color: inherit; text-decoration: underline; overflow-wrap: anywhere; }
.msg-digitando { display: flex; gap: .3rem; align-items: center; min-height: 1.2em; }
.msg-digitando .ponto { width: .4rem; height: .4rem; border-radius: 50%; background: currentColor;
  opacity: .3; animation: webchat-digitando 1.2s infinite; }
.msg-digitando .ponto:nth-child(2) { animation-delay: .2s; }
.msg-digitando .ponto:nth-child(3) { animation-delay: .4s; }
@keyframes webchat-digitando { 30% { opacity: 1; } 60% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .msg-digitando .ponto { animation: none; opacity: .6; } }
.msg-falhou { text-decoration: underline; font-weight: 600; }
.passo { border-top: 1px solid var(--borda); }
.estado { color: var(--suave); }
.botao { border: 0; border-radius: 8px; background: var(--cor); color: var(--cor-texto); font: inherit; }
.rodape { border-top: 1px solid var(--borda); padding: .8rem 1rem 1rem; }
.aviso { margin: 0 0 .5rem; font-size: .75rem; color: var(--suave); }
.aviso a { color: inherit; }
.entrada { display: flex; gap: .5rem; }
.entrada textarea { flex: 1; min-width: 0; padding: .55rem .7rem; border: 1px solid var(--borda-campo);
  border-radius: 8px; font: inherit; color: inherit; background: var(--fundo); resize: none; }
.entrada textarea::placeholder, .coleta input::placeholder { color: var(--suave); opacity: 1; }
.entrada button { padding: .55rem .9rem; border: 0; border-radius: 8px; background: var(--cor);
  color: var(--cor-texto); font: inherit; cursor: pointer; }
.entrada textarea:focus, .coleta input:focus { outline: 2px solid var(--foco, var(--cor)); outline-offset: 1px;
  border-color: var(--foco, var(--cor)); }
.coleta > div { display: flex; flex-direction: column; gap: .25rem; }
.coleta label { font-size: .8rem; font-weight: 500; }
.coleta input { box-sizing: border-box; width: 100%; padding: .55rem .7rem; border: 1px solid var(--borda-campo);
  border-radius: 8px; font: inherit; color: inherit; background: var(--fundo); }
.coleta input[aria-invalid="true"] { border-color: var(--erro); }
.coleta .erro { color: var(--erro); font-size: .75rem; }
.coleta .dica { color: var(--suave); font-size: .75rem; }
.coleta .telefone { display: flex; align-items: center; gap: .4rem; }
.coleta .ddi { font-size: .9rem; color: var(--suave); }
.coleta .ddi[hidden] { display: none; }
.coleta span[role="alert"]:empty { display: none; }
`;

/**
 * O estilo do aviso de privacidade, DEPOIS da folha do cliente e sempre presente. O aviso é o texto
 * que o visitante aceita (o aceite é gravado com a versão dele), então tem de continuar legível com
 * qualquer fundo e qualquer CSS. O validador recusa `!important` na folha do cliente, então estas
 * regras vencem. O `<strong>` (controlador) e o `<a>` (política) herdam daqui: a folha do cliente
 * só mira classes, e eles não têm classe.
 *
 * O aviso fica com estilo fixo e camada própria (`position: relative` + `z-index`); o CSS da janela
 * aceita só cores e cantos, que não mudam o tamanho de nada (`PROPRIEDADES_DA_JANELA`). Todo valor
 * aqui é o que a janela já tem sem CSS do cliente (`ESTILO` acima e o padrão do navegador): sem
 * folha, nada muda na tela.
 */
export const ESTILO_DO_AVISO = `
.aviso { color: var(--suave) !important; background-color: var(--fundo) !important;
  border-style: none !important; border-radius: 0 !important;
  position: relative !important; z-index: 1 !important; }
`;

/** Monta a janela. `csp` vai no cabeçalho da resposta; `html` é o corpo. */
export function montarJanela(entrada: EntradaDaJanela): JanelaMontada {
  const { chave, marca, config, controlador } = entrada;
  const origens = origensValidas(entrada.origens);
  const idioma = entrada.idioma ?? IDIOMA_PADRAO;
  const tag = idiomaVisivelPorCodigo(idioma).tagBcp47;
  const t = (frase: string) => traduzir(frase, idioma);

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
  const paleta = paletaDaJanela(config.cor_de_fundo, cor);
  const politica = politicaProvedora(controlador.politicaUrl);
  const nomeDoControlador = controlador.razaoSocial ?? marca.nome;

  const logo =
    marca.logoUrl !== null && LOGO_SEGURO.test(marca.logoUrl)
      ? `<img class="logo" src="${escaparHtml(marca.logoUrl)}" alt="">`
      : "";

  // Com logo, o nome escrito ao lado repetia o que o logo já diz ("[TORRES DOMUS] Torres Domus").
  // O nome segue no HTML para o leitor de tela (e para o aviso do script, que o lê dali), só não
  // aparece. O subtítulo só aparece quando a configuração tem um título próprio, diferente do
  // nome: sem ele, a janela escrevia o nome duas vezes, uma em cima da outra.
  const classeDoNome = logo !== "" ? ' class="so-leitor"' : "";
  const subtitulo =
    config.titulo !== undefined && config.titulo !== marca.nome
      ? `<span>${escaparHtml(config.titulo)}</span>`
      : "";

  const linkDaPolitica = politica
    ? ` <a href="${escaparHtml(politica)}" target="_blank" rel="noopener noreferrer">${escaparHtml(t("Política de privacidade"))}</a>`
    : "";
  const aviso =
    `${escaparHtml(t("Ao enviar a primeira mensagem, você concorda com o tratamento dos seus dados por"))} ` +
    `<strong>${escaparHtml(nomeDoControlador)}</strong>${nomeDoControlador.endsWith(".") ? "" : "."}${linkDaPolitica}`;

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
    // Empresa do Brasil: o visitante digita DDD + número e o script completa o +55. O país é o
    // da organização, a mesma régua de `telefoneDoPais` (lib/schemas/contacts.ts), e não o
    // idioma: uma empresa de Portugal pode usar o sistema em pt-BR. Fora do Brasil, o telefone
    // segue pedido com + e o código. Só "BR" ou nulo chega ao visitante.
    paisDoTelefone: (entrada.pais ?? PAIS_PADRAO) === PAIS_PADRAO ? "BR" : null,
    versaoDoAviso: TEXTO_DO_AVISO_VERSAO,
    controlador: { razaoSocial: controlador.razaoSocial, politicaUrl: politica },
    // Ajustes da janela (Tarefa 10a): valores com padrao quando ausentes.
    avatar: config.avatar_url || null,
    autoAbrirSegundos: config.auto_abrir_segundos ?? 0,
    som: config.som ?? false,
    respostasRapidas: config.respostas_rapidas ?? [],
    chaveDaVerificacao: entrada.chaveDaVerificacao ?? null,
    // O idioma da janela: a etiqueta (hora, `lang`) e as frases do script já traduzidas.
    idioma: tag,
    textos: textosDoScriptDaJanela(idioma),
  };

  const html = `<!doctype html>
<html lang="${escaparHtml(tag)}" style="--cor: ${cor}; --cor-texto: ${corTexto}; ${variaveisDaPaleta(paleta)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escaparHtml(titulo)}</title>
<style>${ESTILO}</style>${entrada.folha ? `\n<style>${entrada.folha}</style>` : ""}
<style>${ESTILO_DO_AVISO}</style>
</head>
<body>
<div id="webchat-app">
<header class="cabecalho">
${logo}
<div class="marca"><strong${classeDoNome}>${escaparHtml(marca.nome)}</strong>${subtitulo}</div>
</header>
<main id="webchat-mensagens" class="mensagens" aria-live="polite"></main>
<footer class="rodape">
<p class="aviso">${aviso}</p>
<form id="webchat-form" class="entrada">
<textarea id="webchat-texto" rows="1" maxlength="2000" autocomplete="off" placeholder="${escaparHtml(t("Digite sua mensagem"))}" aria-label="${escaparHtml(t("Mensagem"))}"></textarea>
<button id="webchat-enviar" type="submit">${escaparHtml(t("Enviar"))}</button>
</form>
</footer>
</div>
<script type="application/json" id="webchat-config">${jsonSeguro(dados)}</script>
<script src="/webchat-janela.js" defer></script>
</body>
</html>
`;

  return { html, csp: montarCsp(origens, Boolean(entrada.chaveDaVerificacao)) };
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
