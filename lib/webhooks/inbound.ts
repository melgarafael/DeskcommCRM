/**
 * Parsing do inbound de captação: field_map → lead normalizado + HMAC.
 * Sem I/O — puro, testável. A rota (webhooks/in/[token]) faz o resto.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { normalizePhoneBR } from "@/lib/channels/phone-variants";
import type {
  AtribuicaoDeAnuncio,
  PlataformaDeAnuncio,
} from "@/lib/leads/atribuicao-de-anuncio";
import { fbcAPartirDoFbclid } from "@/lib/plataformas-de-anuncio/meta/fbc";
import { lerIdentificadoresGoogle } from "@/lib/plataformas-de-anuncio/google/identificadores";
import { normalizarMetadadosGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";

export interface FieldMap {
  name?: string[];
  phone?: string[];
  email?: string[];
  /**
   * O(s) campo(s) do formulário que trazem a resposta de consentimento (#6607).
   * Diferente de nome/telefone/e-mail, não há default: um envio genérico não
   * pergunta autorização a ninguém, e adivinhar por nome de campo seria
   * inventar uma pergunta que o formulário talvez não faça.
   */
  consent?: string[];
}

const DEFAULT_FIELD_MAP: Required<Omit<FieldMap, "consent">> = {
  name: ["name", "nome", "full_name", "fullname"],
  phone: ["phone", "telefone", "whatsapp", "celular", "phone_number", "tel"],
  email: ["email", "e-mail", "mail"],
};

/**
 * Chaves que a PLATAFORMA do formulário põe no envio e que não são resposta de
 * ninguém. O JetFormBuilder manda `__refer`, `__form_id` e `__is_ajax` junto com
 * os campos do formulário (medido num envio real, 2026-09-30); o WordPress
 * acrescenta nonce e referer. Entrando em `custom_fields`, apareciam no card do
 * lead como se a pessoa as tivesse preenchido.
 *
 * Lista NOMEADA, e não "tudo que começa com `_`": um formulário próprio pode ter
 * um campo legítimo chamado `_origem`, e descartá-lo em silêncio seria perder
 * dado de cliente. Só cai o que é conhecidamente da plataforma.
 */
export const CHAVES_DE_PLATAFORMA = new Set([
  "__refer",
  "__form_id",
  "__is_ajax",
  "__queried_post_id",
  "_wpnonce",
  "_wp_http_referer",
  "_jet_engine_refer",
  "_jet_engine_booking_form_id",
  "jfb_preview_nonce",
  "_jfb_current_render_states",
  "_jfb_current_render_states[]",
]);

/**
 * As chaves com que uma PLATAFORMA DE ANÚNCIO marca o clique que trouxe a pessoa
 * (issue #2317).
 *
 * Quem anuncia para uma landing page com FORMULÁRIO manda `fbclid`, `fbc`,
 * `fbp`, `gclid`, `ad_id`, `adset_id` e `campaign_id` no envio. Até aqui elas
 * caíam em `custom_fields` — apareciam no card do lead como se a pessoa as
 * tivesse preenchido — e a origem do anúncio se perdia: `lib/conversoes`, que lê
 * a atribuição do contato, não sabia de que clique veio uma venda de formulário.
 *
 * RESERVADAS, e por isso seguem o MESMO caminho do `utm_*`: vão para
 * `source_metadata`, de onde a atribuição do contato é estampada
 * (`extrairAtribuicaoDoInbound`) com a guarda de primeiro toque que o
 * clique-pro-WhatsApp já usa.
 *
 * Lista NOMEADA e FECHADA, como `CHAVES_DE_PLATAFORMA`: um formulário próprio
 * pode ter um campo legítimo chamado `campaign` ou `origem`, e não é trabalho
 * deste módulo adivinhar. Só o que é conhecidamente identificador de anúncio cai
 * aqui. Os identificadores só-iOS (`gbraid`/`wbraid`, issue #6417) entram
 * também: é o que o Google manda no clique de iOS, sem `gclid`.
 *
 * ─── Uma lista só, três mapeadores (issue #3149) ───────────────────────────
 *
 * Quem lê esta lista são os TRÊS caminhos de entrada, e não só o genérico: o
 * genérico (`mapInboundPayload`) e os dedicados de terceiro (`elementor.ts`,
 * `rdstation.ts`, `respondi.ts`), que só mudam ONDE procurar a chave — cada um
 * na forma do seu fornecedor — e entregam em `source_metadata` do mesmo jeito.
 * Fornecedor novo entra por aqui, não com uma lista própria.
 */
export const CHAVES_DE_ANUNCIO: ReadonlySet<string> = new Set([
  "fbclid",
  "fbc",
  "fbp",
  "gclid",
  "gbraid",
  "wbraid",
  "ad_id",
  "adset_id",
  "campaign_id",
  // IDs do Google Ads (issue #6334): inequívocos, ao contrário do `campaign_id`
  // genérico — que a Meta também usa. São os mesmos que o sufixo da campanha
  // manda para o Desempenho no Google.
  "google_campaign_id",
  "google_adgroup_id",
  "google_ad_id",
  "google_customer_id",
]);

const CHAVES_DE_ANUNCIO_GOOGLE: ReadonlySet<string> = new Set([
  "google_campaign_id",
  "google_adgroup_id",
  "google_ad_id",
  "google_customer_id",
]);

const CHAVES_DE_CLIQUE_GOOGLE: ReadonlySet<string> = new Set(["gclid", "gbraid", "wbraid"]);

/**
 * Valor que deve seguir para `source_metadata` quando a chave é de anúncio.
 *
 * Para os IDs do Google a validação é a MESMA do painel e do clique-pro-WhatsApp
 * (`normalizarMetadadosGoogle`): ID fora do formato numérico ou conta fora do
 * formato de dez dígitos não entra como metadado, e o envio continua sem
 * derrubar a captação. Os identificadores de CLIQUE (`gclid`/`gbraid`/`wbraid`)
 * passam por `lerIdentificadoresGoogle`: macro não resolvida (`{gbraid}`) é
 * recusada e o valor vai como veio (o `gbraid` diferencia maiúsculas de
 * minúsculas). Chave que não é de anúncio devolve `null`.
 */
export function valorDaChaveDeAnuncio(chave: string, valor: string): string | null {
  const k = chave.trim().toLowerCase();
  if (!CHAVES_DE_ANUNCIO.has(k)) return null;
  if (CHAVES_DE_CLIQUE_GOOGLE.has(k)) {
    if (k === "gclid") return lerIdentificadoresGoogle({ gclid: valor })?.gclid ?? null;
    if (k === "gbraid") return lerIdentificadoresGoogle({ gbraid: valor })?.gbraid ?? null;
    return lerIdentificadoresGoogle({ wbraid: valor })?.wbraid ?? null;
  }
  if (!CHAVES_DE_ANUNCIO_GOOGLE.has(k)) return valor;
  const lido = normalizarMetadadosGoogle({ [k]: valor });
  return lido[k as keyof typeof lido] ?? null;
}

export interface MappedLead {
  name: string | null;
  phone: string | null;
  email: string | null;
  custom_fields: Record<string, string>;
  source_metadata: Record<string, string>;
}

/**
 * A chave é de anúncio? Normaliza a chave do payload (é o que os mapeadores
 * dedicados precisam chamar quando o identificador do campo deles é livre — o
 * `id` do Elementor, o rótulo da pergunta do Respondi).
 */
export function ehChaveDeAnuncio(chave: string): boolean {
  return CHAVES_DE_ANUNCIO.has(chave.trim().toLowerCase());
}

// A regra mora em `lib/channels/phone-variants.ts`, que o componente de cliente
// também importa (este módulo carrega `node:crypto`).
export { normalizePhoneBR };

function firstMatch(payload: Record<string, unknown>, aliases: string[]): { key: string; value: string } | null {
  const lowered = new Map(Object.keys(payload).map((k) => [k.toLowerCase(), k]));
  for (const alias of aliases) {
    const key = lowered.get(alias.toLowerCase());
    if (key !== undefined) {
      const v = payload[key];
      if (typeof v === "string" && v.trim()) return { key, value: v.trim() };
    }
  }
  return null;
}

/**
 * Respostas de consentimento reconhecidas (#6607).
 *
 * Só o que a pessoa respondeu por escrito conta; silêncio, campo ausente ou
 * texto não reconhecido continuam "nada afirmado". `1` e `on` são o que um
 * checkbox HTML manda quando não há valor próprio — o mesmo sinal que
 * `yes`/`true`/`sim`; `0` e `off` são o mesmo sinal para o "não".
 */
const RESPOSTA_AFIRMATIVA = /^(1|on|yes|true|sim|aceito|autorizo|concordo)\b/i;
const RESPOSTA_NEGATIVA = /^(0|off|no|false|n[aã]o|recuso|discordo)\b/i;

export type RespostaDeConsentimento = "concedido" | "recusado";

/**
 * O que o formulário deste envio responde sobre consentimento? (#6607)
 *
 * Lê os campos indicados em `field_map.consent` (lista de nomes de campo, na
 * mesma convenção de `name`/`phone`/`email`) e devolve a primeira resposta
 * reconhecida. Sem `field_map.consent`, com o campo ausente ou com um texto
 * que não é nem "sim" nem "não", devolve `null`: este envio não afirma nada.
 *
 * Puro, sem I/O: quem decide o que gravar em `contacts.consent` é a rota.
 */
export function respostaDeConsentimentoNoEnvio(
  payload: Record<string, unknown>,
  fieldMap: FieldMap = {},
): RespostaDeConsentimento | null {
  const lowered = new Map(Object.keys(payload).map((k) => [k.toLowerCase(), k]));
  for (const alias of fieldMap.consent ?? []) {
    const key = lowered.get(alias.toLowerCase());
    if (key === undefined) continue;
    const valor = payload[key];
    if (valor === true) return "concedido";
    if (valor === false) return "recusado";
    if (typeof valor !== "string") continue;
    const texto = valor.trim();
    if (RESPOSTA_AFIRMATIVA.test(texto)) return "concedido";
    if (RESPOSTA_NEGATIVA.test(texto)) return "recusado";
  }
  return null;
}

export function mapInboundPayload(
  payload: Record<string, unknown>,
  fieldMap: FieldMap = {},
): MappedLead {
  const map: Required<Omit<FieldMap, "consent">> = {
    name: [...(fieldMap.name ?? []), ...DEFAULT_FIELD_MAP.name],
    phone: [...(fieldMap.phone ?? []), ...DEFAULT_FIELD_MAP.phone],
    email: [...(fieldMap.email ?? []), ...DEFAULT_FIELD_MAP.email],
  };

  const nameHit = firstMatch(payload, map.name);
  const phoneHit = firstMatch(payload, map.phone);
  const emailHit = firstMatch(payload, map.email);
  const consumed = new Set([nameHit?.key, phoneHit?.key, emailHit?.key].filter(Boolean));

  const custom_fields: Record<string, string> = {};
  const source_metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (consumed.has(key) || CHAVES_DE_PLATAFORMA.has(key)) continue;
    const str =
      typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : null;
    if (str === null) continue; // objetos/arrays aninhados: descartados no v1
    const chave = key.toLowerCase();
    // As chaves de CAMPANHA — `utm_*` e as de anúncio reservadas — descrevem como
    // a pessoa CHEGOU, não o que ela respondeu: vão para `source_metadata`, onde
    // viram a atribuição do contato, e não aparecem no card como campo
    // preenchido. `CHAVES_DE_ANUNCIO` é a lista da issue #2317.
    if (chave.startsWith("utm_")) source_metadata[chave] = str;
    else if (CHAVES_DE_ANUNCIO.has(chave)) {
      const valorDeAnuncio = valorDaChaveDeAnuncio(chave, str);
      if (valorDeAnuncio !== null) source_metadata[chave] = valorDeAnuncio;
    } else custom_fields[key] = str;
  }

  return {
    name: nameHit?.value ?? null,
    phone: normalizePhoneBR(phoneHit?.value),
    email: emailHit?.value ?? null,
    custom_fields,
    source_metadata,
  };
}

/** String não-vazia de um valor de payload (string, número) ou null. */
function chaveDeAnuncio(valor: unknown): string | null {
  if (typeof valor === "string") return valor.trim() || null;
  if (typeof valor === "number") return String(valor);
  return null;
}

/**
 * A atribuição de anúncio do webhook de entrada (issue #2317) — a MESMA gravação
 * do clique-pro-WhatsApp, a partir de outro transporte: o formulário.
 *
 * ─── UM extrator, TRÊS mapeadores (issue #3149) ─────────────────────────────
 *
 * A função recebe um registro CHATO de chave→valor, e é só isso que ela exige:
 * pode ser o payload CRU do envio genérico (chaves de topo, como um formulário
 * plano ou o Zapier manda) ou os `source_metadata` que um mapeador dedicado
 * acabou de montar — do Elementor (campos em colchetes), do RD Station
 * (envelope `leads[]`) ou do Respondi (respostas por rótulo de pergunta). Os
 * três entregam o clique no MESMO lugar (`source_metadata`), e é este o único
 * ponto que decide plataforma e identidade. Um segundo extrator, escrito dentro
 * de um mapeador, é justamente o que não se faz aqui: divergiria da regra de
 * `fbclid`/`fbc`/`gclid` na primeira mudança.
 *
 * O payload traz o CLIQUE (`fbclid`/`fbc` da Meta, `gclid`/`gbraid`/`wbraid` do
 * Google) e, quando
 * o formulário é montado para isso, os ids da peça (`ad_id`, `adset_id`,
 * `campaign_id`). Devolve o formato AGNÓSTICO que `estamparAtribuicaoDoContato`
 * grava — a guarda de primeiro toque fica no banco, e NÃO há uma segunda cópia
 * dela aqui.
 *
 * A plataforma é decidida pelo clique presente: `fbclid`/`fbc` → Meta,
 * `gclid`/`gbraid`/`wbraid` → Google. Os três identificadores do Google são
 * validados juntos por `lerIdentificadoresGoogle` (issue #6417): o clique de
 * iOS (`gbraid`/`wbraid`) NÃO vira `gclid`, e macro não resolvida é recusada.
 * Um payload com Meta e Google é ambíguo — uma landing page que recebe as duas
 * redes — e a precedência é a do título da issue: Meta antes de Google.
 * Declarada, e não deixada à ordem das chaves no objeto.
 *
 * Sem identificador de CLIQUE não há atribuição: `ad_id` sozinho não diz de qual
 * rede o clique veio, e escolher uma seria inventar a conta que recebe a
 * conversão. As chaves seguem em `source_metadata`/`ad_raw` de qualquer forma —
 * é a prova de onde o dado saiu, não um dado descartado.
 *
 * Não há `ctwa_clid` aqui: este caminho é de FORMULÁRIO, não de clique-pro-WhatsApp.
 */
export function extrairAtribuicaoDoInbound(
  origens: Record<string, unknown>,
): AtribuicaoDeAnuncio | null {
  const chaves: Record<string, string> = {};
  for (const [key, value] of Object.entries(origens)) {
    const k = key.trim().toLowerCase();
    if (!CHAVES_DE_ANUNCIO.has(k)) continue;
    const v = chaveDeAnuncio(value);
    if (v === null) continue;
    const validado = valorDaChaveDeAnuncio(k, v);
    if (validado !== null) chaves[k] = validado;
  }

  const fbclid = chaves.fbclid ?? null;
  const fbc = chaves.fbc ?? null;
  // O conjunto de clique do Google vai inteiro para o Data Manager e o
  // `identificadorParaUpload` escolhe o do caminho antigo (gclid > gbraid >
  // wbraid). Sem `click_identifiers` no bruto, a leitura do envio cairia em
  // `{ gclid: ad_source_id }` e converteria um clique só-iOS em gclid.
  const idsGoogle = lerIdentificadoresGoogle(
    Object.fromEntries(
      (["gclid", "gbraid", "wbraid"] as const)
        .map((chave) => [chave, chaves[chave]] as const)
        .filter(([, valor]) => valor !== undefined),
    ),
  );
  const plataforma: PlataformaDeAnuncio | null =
    fbclid || fbc ? "meta_ads" : idsGoogle ? "google_ads" : null;
  if (!plataforma) return null;

  const sourceId =
    plataforma === "meta_ads"
      ? (fbclid ?? fbc)
      : (idsGoogle?.gclid ?? idsGoogle?.gbraid ?? idsGoogle?.wbraid ?? null);
  if (!sourceId) return null;

  // Os mesmos metadados que o clique-pro-WhatsApp carrega (`metadadosDaCampanha`),
  // montados SÓ com as chaves canônicas: o alias genérico `campaign_id` é
  // ambíguo entre Meta e Google e não pode virar conta/campanha Google aqui.
  const metadataCanonico: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(origens)) {
    const k = key.trim().toLowerCase();
    if (k.startsWith("utm_")) metadataCanonico[k] = value;
  }
  for (const chave of CHAVES_DE_ANUNCIO_GOOGLE) {
    const valor = chaves[chave];
    if (valor !== undefined) metadataCanonico[chave] = valor;
  }
  const metadadosDaCampanha =
    plataforma === "google_ads" ? normalizarMetadadosGoogle(metadataCanonico) : undefined;
  const bruto: Record<string, unknown> = { ...chaves };
  // `click_identifiers` só é necessário quando há identificador só-iOS: sem o
  // conjunto explícito a leitura do envio cairia em `{ gclid: ad_source_id }` e
  // converteria `gbraid`/`wbraid` em `gclid`. Para só `gclid` o fallback antigo
  // já é o próprio clique, e o bruto mantém a forma que os testes vizinhos cobram.
  if (plataforma === "google_ads" && idsGoogle && (idsGoogle.gbraid || idsGoogle.wbraid)) {
    bruto.click_identifiers = idsGoogle;
  }

  return {
    plataforma,
    sourceId,
    adId: chaves.ad_id ?? null,
    titulo: null,
    corpo: null,
    sourceUrl: null,
    ...(metadadosDaCampanha && Object.keys(metadadosDaCampanha).length > 0
      ? { metadadosDaCampanha }
      : {}),
    // ─── O clique de FORMULÁRIO não é `ctwa_clid` (#2317) ────────────────────
    //
    // Na Meta, a identidade de quem chegou por PÁGINA é o par `fbc`/`fbp` (o
    // cookie que o pixel escreveu), não o `ctwa_clid` do anúncio
    // clique-pro-WhatsApp. Quando o formulário manda só o `fbclid`, o `fbc` é
    // remontado: sem ele a venda de formulário não tem NENHUMA identidade de
    // navegador para a plataforma casar, e mandar o `fbclid` cru no lugar do
    // `ctwa_clid` é o defeito que este campo existe para não repetir.
    //
    // O instante do `fbc` é o da CAPTURA aqui (o envio do formulário): é quando
    // este servidor vê o `fbclid` pela primeira vez. O `fbclid` não carrega a
    // hora do clique, e inventar uma data antiga não melhoraria a atribuição.
    // O valor cru segue em `bruto`, que é a prova.
    ...(plataforma === "meta_ads"
      ? {
          identidadeDoNavegador: {
            fbc: fbc ?? (fbclid ? fbcAPartirDoFbclid(fbclid, Date.now()) : null),
            fbp: chaves.fbp ?? null,
          },
        }
      : {}),
    bruto,
  };
}

/** HMAC SHA-256 hex do raw body. Header: X-Deskcomm-Signature. */
export function verifyInboundSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(header, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
