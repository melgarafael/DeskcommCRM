/**
 * Canal de SMS (#4415) — a conversa com o fornecedor, e só ela.
 *
 * Este arquivo é o ÚNICO lugar que conhece a API do fornecedor de SMS: a URL,
 * o formato do formulário, a assinatura do webhook e os códigos de erro. Fora
 * de `lib/channels/` ninguém cita o nome (invariante 1 da doutrina de
 * restrição de canal); quem envia pergunta capacidades e chama o adapter.
 *
 * Tudo aqui é função pura ou `fetch` com teto de espera — sem banco. A
 * credencial chega pronta de quem chama, e nunca entra numa mensagem de erro:
 * a mensagem é gravada em `messages.error_message` e em log.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { MAX_MEDIA_BYTES, MediaTooLargeError, type FetchedMedia } from "@/lib/messaging/media/types";

const API_BASE = "https://api.twilio.com/2010-04-01";

/** Teto de espera: um fornecedor que pendura a conexão pendura o turno do agente junto. */
const TETO_DE_ESPERA_MS = 20_000;

/** Account SID: `AC` + 32 hexadecimais. Validado antes de virar pedaço de URL. */
const ACCOUNT_SID = /^AC[0-9a-f]{32}$/i;

/** Número no formato internacional (E.164): `+`, de 8 a 15 dígitos. */
const E164 = /^\+[1-9]\d{7,14}$/;

export interface SmsCredentials {
  accountSid: string;
  authToken: string;
}

export interface SmsEnviado {
  /** Id da mensagem no fornecedor (`SM…`/`MM…`). */
  sid: string;
}

/**
 * O que a recusa do fornecedor quer dizer para o CRM — a única tradução de
 * código numérico para decisão. Quem chama decide pela categoria, não pelo
 * número, para que o número nunca vaze para fora deste arquivo.
 */
export type MotivoDaRecusa =
  /** O destinatário respondeu STOP: a operadora bloqueia e o contato deve ser marcado. */
  | "destinatario_descadastrado"
  /** Pediu para desacelerar: não é falha da mensagem, é para tentar de novo depois. */
  | "desacelerar"
  /** Número de destino inválido ou que não recebe SMS. */
  | "destino_invalido"
  /** Credencial recusada ou conta suspensa: reconectar o canal. */
  | "credencial"
  /** Número de origem não registrado para envio comercial nos EUA (A2P 10DLC). */
  | "remetente_nao_registrado"
  /**
   * A conta do fornecedor foi suspensa entre o envio e a entrega, quase sempre
   * por saldo. Reconectar não resolve: é recarregar a conta.
   */
  | "conta_suspensa"
  | "outro";

/** Códigos documentados do fornecedor → categoria. O que não está aqui é `outro`. */
const CATEGORIA_DO_CODIGO: Record<number, MotivoDaRecusa> = {
  21610: "destinatario_descadastrado",
  20429: "desacelerar",
  14107: "desacelerar",
  21211: "destino_invalido",
  21614: "destino_invalido",
  21612: "destino_invalido",
  20003: "credencial",
  20005: "credencial",
  30034: "remetente_nao_registrado",
  30002: "conta_suspensa",
};

export function motivoDaRecusa(codigo: number | null, httpStatus: number): MotivoDaRecusa {
  if (codigo !== null && CATEGORIA_DO_CODIGO[codigo]) return CATEGORIA_DO_CODIGO[codigo];
  if (httpStatus === 429) return "desacelerar";
  if (httpStatus === 401 || httpStatus === 403) return "credencial";
  return "outro";
}

/** Erro de envio com a categoria já resolvida. O texto nunca carrega o token. */
export class SmsRecusado extends Error {
  readonly motivo: MotivoDaRecusa;
  readonly codigo: number | null;
  readonly httpStatus: number;

  constructor(motivo: MotivoDaRecusa, codigo: number | null, httpStatus: number, detalhe: string) {
    super(`sms_send_failed: ${codigo ?? httpStatus} ${detalhe}`.slice(0, 300));
    this.name = "SmsRecusado";
    this.motivo = motivo;
    this.codigo = codigo;
    this.httpStatus = httpStatus;
  }
}

export function numeroE164Valido(numero: string): boolean {
  return E164.test(numero);
}

function autorizacao(creds: SmsCredentials): string {
  return `Basic ${Buffer.from(`${creds.accountSid}:${creds.authToken}`, "utf8").toString("base64")}`;
}

/**
 * Envia um SMS de texto. Devolve o id do fornecedor ou LANÇA `SmsRecusado`.
 *
 * Valida a forma de tudo antes de sair da máquina: um Account SID fora do
 * formato viraria um caminho de URL arbitrário, e número fora do E.164 é
 * recusa certa do outro lado, só que mais cara de diagnosticar.
 */
export async function enviarSms(
  creds: SmsCredentials,
  input: { de: string; para: string; texto: string; avisoDeStatusUrl?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<SmsEnviado> {
  // Conta, chave e origem fora do lugar são problema da CONEXÃO, não da
  // mensagem: saem como `credencial`, que o adapter traduz em `notConfigured`
  // (a mensagem fica na fila até reconectar). Um `Error` cru aqui cairia em
  // `unknownError` e marcaria a mensagem como falha.
  if (!ACCOUNT_SID.test(creds.accountSid)) {
    throw new SmsRecusado("credencial", null, 0, "sms_account_invalid: identificador da conta fora do formato");
  }
  if (!creds.authToken) throw new SmsRecusado("credencial", null, 0, "sms_not_configured: conta de SMS sem chave de acesso");
  if (!numeroE164Valido(input.de)) {
    throw new SmsRecusado("credencial", null, 0, "sms_from_invalid: número de origem fora do formato internacional");
  }
  if (!numeroE164Valido(input.para)) {
    throw new SmsRecusado("destino_invalido", null, 0, "número de destino fora do formato internacional");
  }
  if (input.texto.trim().length === 0) throw new SmsRecusado("outro", null, 0, "sms_empty_body: mensagem de texto sem corpo");

  const form = new URLSearchParams({ From: input.de, To: input.para, Body: input.texto });
  // O aviso de status vai para a mesma URL do recebimento (mesma assinatura).
  // Só https: o fornecedor recusa o envio inteiro por um callback inválido.
  if (input.avisoDeStatusUrl && /^https:\/\//.test(input.avisoDeStatusUrl)) {
    form.set("StatusCallback", input.avisoDeStatusUrl);
  }

  const res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: autorizacao(creds),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
  });

  const json = (await res.json().catch(() => null)) as
    | { sid?: unknown; code?: unknown; message?: unknown }
    | null;

  if (!res.ok) {
    const codigo = typeof json?.code === "number" ? json.code : null;
    const detalhe = typeof json?.message === "string" ? json.message : res.statusText;
    throw new SmsRecusado(motivoDaRecusa(codigo, res.status), codigo, res.status, detalhe);
  }
  if (typeof json?.sid !== "string" || json.sid.length === 0) {
    throw new Error("sms_send_without_id: o fornecedor aceitou o envio sem devolver id.");
  }
  return { sid: json.sid };
}

/** Id de um número no fornecedor: `PN` + 32 hexadecimais. */
const NUMERO_ID = /^PN[0-9a-f]{32}$/i;

export function numeroIdValido(numeroId: string): boolean {
  return NUMERO_ID.test(numeroId);
}

/**
 * O número ainda existe nesta conta e esta chave ainda vale? É a sonda de
 * saúde da conexão: `ok` responde as duas perguntas de uma vez. Recusa de
 * credencial ou número sumido voltam como `recusado` (o canal caiu); falha de
 * rede volta como `inalcancavel` (não dá para dizer que caiu).
 */
export async function consultarNumero(
  creds: SmsCredentials,
  numeroId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ estado: "ok"; numero: string } | { estado: "recusado" | "inalcancavel"; detalhe: string }> {
  if (!ACCOUNT_SID.test(creds.accountSid) || !NUMERO_ID.test(numeroId)) {
    return { estado: "recusado", detalhe: "identificador fora do formato" };
  }
  let res: Response;
  try {
    res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/IncomingPhoneNumbers/${numeroId}.json`, {
      method: "GET",
      headers: { Authorization: autorizacao(creds) },
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
  } catch (err) {
    return { estado: "inalcancavel", detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro_desconhecido" };
  }
  const json = (await res.json().catch(() => null)) as { phone_number?: unknown; message?: unknown } | null;
  if (res.ok && typeof json?.phone_number === "string") return { estado: "ok", numero: json.phone_number };
  const detalhe = `${res.status} ${typeof json?.message === "string" ? json.message : res.statusText}`.slice(0, 200);
  if (res.status === 401 || res.status === 403 || res.status === 404) return { estado: "recusado", detalhe };
  return { estado: "inalcancavel", detalhe };
}

/** Uma linha do uso do mês: quantas mensagens e quanto a conta cobrou por elas. */
export interface LinhaDeUso {
  mensagens: number;
  preco: number;
}

/**
 * O uso de mensagens da conta de SMS no mês corrente, como a própria conta
 * cobra (Usage Records, `ThisMonth`). É o que deixa quem opera dizer ao cliente
 * quanto o canal custou, sem somar mensagem por mensagem: o preço de cada uma
 * chega atrasado e o aviso de status não o traz.
 *
 * - `sms` e `mms`: mensagens enviadas e recebidas. O preço já conta as partes
 *   cobradas; a contagem é de mensagens, não de partes.
 * - `taxasDasOperadoras`: as taxas das operadoras dos EUA, que a conta lança
 *   numa categoria própria.
 * - `registroA2p`: as taxas do registro de remetente (A2P 10DLC).
 *
 * O total é da CONTA, não do número: se a mesma conta atende outros números
 * ou outros sistemas, eles entram na soma. A tela diz isso.
 */
export interface UsoDoMes {
  inicio: string | null;
  fim: string | null;
  atualizadoEm: string | null;
  moeda: string | null;
  sms: LinhaDeUso;
  mms: LinhaDeUso;
  taxasDasOperadoras: number;
  registroA2p: number;
  total: number;
}

// Limite conhecido: a documentação lista `sms` e `sms-messages-carrierfees` como
// categorias separadas, mas ninguém conferiu numa conta real se o `price` de
// `sms` já traz as taxas das operadoras. Se trouxer, a fatia das taxas entra
// duas vezes no total (erro para cima, do tamanho de `taxasDasOperadoras`).
const CATEGORIAS_DO_USO = ["sms", "mms", "sms-messages-carrierfees", "mms-messages-carrierfees", "a2p-registration-fees"];

function numeroDoUso(valor: unknown): number {
  const n = typeof valor === "number" ? valor : typeof valor === "string" ? Number(valor) : NaN;
  // O sinal do preço não é documentado; o que importa é o valor cobrado.
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

/** Soma em dinheiro sem o resto do ponto flutuante (o fornecedor cobra em até 5 casas). */
function somaDoUso(...valores: number[]): number {
  return Math.round(valores.reduce((t, v) => t + v, 0) * 1e5) / 1e5;
}

export async function usoDoMes(
  creds: SmsCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; uso: UsoDoMes } | { ok: false; detalhe: string }> {
  if (!ACCOUNT_SID.test(creds.accountSid)) return { ok: false, detalhe: "identificador da conta fora do formato" };
  // Sem `Category`, a conta devolve uma linha por categoria; `PageSize` largo
  // para a página trazer todas e a leitura ser uma chamada só.
  const url = `${API_BASE}/Accounts/${creds.accountSid}/Usage/Records/ThisMonth.json?PageSize=1000`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: autorizacao(creds) },
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
  } catch (err) {
    return { ok: false, detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro" };
  }
  const json = (await res.json().catch(() => null)) as {
    usage_records?: Array<Record<string, unknown>>;
    message?: unknown;
  } | null;
  if (!res.ok || !Array.isArray(json?.usage_records)) {
    return { ok: false, detalhe: `${res.status} ${typeof json?.message === "string" ? json.message : ""}`.trim() };
  }

  const porCategoria = new Map<string, Record<string, unknown>>();
  for (const r of json.usage_records) {
    if (typeof r.category === "string" && CATEGORIAS_DO_USO.includes(r.category)) porCategoria.set(r.category, r);
  }
  const linha = (categoria: string): LinhaDeUso => ({
    mensagens: numeroDoUso(porCategoria.get(categoria)?.count),
    preco: numeroDoUso(porCategoria.get(categoria)?.price),
  });
  const preco = (categoria: string) => numeroDoUso(porCategoria.get(categoria)?.price);
  const texto = (campo: string): string | null => {
    for (const r of json.usage_records ?? []) if (typeof r[campo] === "string" && r[campo]) return r[campo] as string;
    return null;
  };

  const sms = linha("sms");
  const mms = linha("mms");
  const taxasDasOperadoras = somaDoUso(preco("sms-messages-carrierfees"), preco("mms-messages-carrierfees"));
  const registroA2p = preco("a2p-registration-fees");
  const moeda = [...porCategoria.values()].map((r) => r.price_unit).find((m) => typeof m === "string" && m);
  return {
    ok: true,
    uso: {
      inicio: texto("start_date"),
      fim: texto("end_date"),
      atualizadoEm: texto("as_of"),
      moeda: typeof moeda === "string" ? moeda.toUpperCase() : null,
      sms,
      mms,
      taxasDasOperadoras,
      registroA2p,
      total: somaDoUso(sms.preco, mms.preco, taxasDasOperadoras, registroA2p),
    },
  };
}

export type RecebimentoDoNumero = "apontado" | "outro_endereco" | "sem_resposta";

/**
 * Para onde o número entrega o SMS que chega (`sms_url`)? A tela de conexão
 * pergunta isso ao abrir, porque o resultado do `apontarRecebimentoDoNumero` só
 * existe na resposta da conexão: depois de recarregar a página, sem esta
 * leitura, o cartão afirmaria que o número aponta para cá sem saber.
 *
 * - `apontado`: o `sms_url` do número é a URL deste CRM.
 * - `outro_endereco`: a conta respondeu, e o número entrega noutro lugar (ou
 *   em lugar nenhum).
 * - `sem_resposta`: não deu para perguntar (rede, chave recusada, número que
 *   sumiu). A tela não afirma nada nesse caso.
 *
 * Limite: número dentro de um Messaging Service recebe pela configuração do
 * serviço, que esta leitura não vê; a tela segue dizendo isso no texto.
 */
export async function recebimentoDoNumero(
  creds: SmsCredentials,
  numeroId: string,
  urlEsperada: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RecebimentoDoNumero> {
  if (!ACCOUNT_SID.test(creds.accountSid) || !NUMERO_ID.test(numeroId)) return "sem_resposta";
  let res: Response;
  try {
    res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/IncomingPhoneNumbers/${numeroId}.json`, {
      method: "GET",
      headers: { Authorization: autorizacao(creds) },
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
  } catch {
    return "sem_resposta";
  }
  if (!res.ok) return "sem_resposta";
  const json = (await res.json().catch(() => null)) as { sms_url?: unknown } | null;
  if (!json) return "sem_resposta";
  return typeof json.sms_url === "string" && json.sms_url.trim() === urlEsperada ? "apontado" : "outro_endereco";
}

export type AchadoDoNumero =
  | { ok: true; numeroId: string; numero: string; nome: string | null }
  | { ok: false; motivo: "credencial" | "numero_fora_da_conta" | "inalcancavel"; detalhe: string };

/**
 * O número informado é desta conta? Devolve o id dele (`PN…`), que é o que a
 * conexão guarda. É também a prova de que a chave vale: a busca exige
 * autenticação, então `credencial` sai daqui quando a chave está errada.
 */
export async function acharNumeroNaConta(
  creds: SmsCredentials,
  numeroE164: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AchadoDoNumero> {
  if (!ACCOUNT_SID.test(creds.accountSid)) {
    return { ok: false, motivo: "credencial", detalhe: "identificador da conta fora do formato" };
  }
  if (!E164.test(numeroE164)) {
    return { ok: false, motivo: "numero_fora_da_conta", detalhe: "número fora do formato internacional" };
  }
  const q = new URLSearchParams({ PhoneNumber: numeroE164 });
  let res: Response;
  try {
    res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/IncomingPhoneNumbers.json?${q}`, {
      method: "GET",
      headers: { Authorization: autorizacao(creds) },
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
  } catch (err) {
    return { ok: false, motivo: "inalcancavel", detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro" };
  }
  const json = (await res.json().catch(() => null)) as {
    incoming_phone_numbers?: Array<{ sid?: unknown; phone_number?: unknown; friendly_name?: unknown }>;
    message?: unknown;
  } | null;
  if (res.status === 401 || res.status === 403) {
    return { ok: false, motivo: "credencial", detalhe: `${res.status}` };
  }
  if (!res.ok) {
    return { ok: false, motivo: "inalcancavel", detalhe: `${res.status} ${typeof json?.message === "string" ? json.message : ""}`.trim() };
  }
  const achado = (json?.incoming_phone_numbers ?? []).find(
    (n) => typeof n.sid === "string" && NUMERO_ID.test(n.sid) && n.phone_number === numeroE164,
  );
  if (!achado) return { ok: false, motivo: "numero_fora_da_conta", detalhe: numeroE164 };
  return {
    ok: true,
    numeroId: achado.sid as string,
    numero: numeroE164,
    nome: typeof achado.friendly_name === "string" ? achado.friendly_name : null,
  };
}

/**
 * Aponta o recebimento de SMS do número para a URL do CRM (`SmsUrl`, POST).
 *
 * Limite conhecido: número que está num Messaging Service (o caminho do
 * registro A2P nos EUA) recebe pela configuração do SERVIÇO, não do número —
 * a menos que o serviço esteja em "Defer to sender's webhook". A tela mostra a
 * URL para quem precisar colar lá.
 */
export async function apontarRecebimentoDoNumero(
  creds: SmsCredentials,
  numeroId: string,
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; detalhe: string }> {
  if (!ACCOUNT_SID.test(creds.accountSid) || !NUMERO_ID.test(numeroId)) {
    return { ok: false, detalhe: "identificador fora do formato" };
  }
  if (!/^https:\/\//.test(url)) return { ok: false, detalhe: "a URL de recebimento precisa ser https" };
  try {
    const res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/IncomingPhoneNumbers/${numeroId}.json`, {
      method: "POST",
      headers: { Authorization: autorizacao(creds), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ SmsUrl: url, SmsMethod: "POST" }).toString(),
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
    if (res.ok) return { ok: true };
    const json = (await res.json().catch(() => null)) as { message?: unknown } | null;
    return { ok: false, detalhe: `${res.status} ${typeof json?.message === "string" ? json.message : ""}`.trim() };
  } catch (err) {
    return { ok: false, detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro" };
  }
}

/**
 * Devolve o recebimento do número (SmsUrl vazio): o par exato do que a conexão
 * fez em `apontarRecebimentoDoNumero`. Sem isto, depois de desconectar o
 * fornecedor seguiria entregando numa URL que virou 404.
 */
export async function limparRecebimentoDoNumero(
  creds: SmsCredentials,
  numeroId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; detalhe: string }> {
  if (!ACCOUNT_SID.test(creds.accountSid) || !NUMERO_ID.test(numeroId)) {
    return { ok: false, detalhe: "identificador fora do formato" };
  }
  try {
    const res = await fetchImpl(`${API_BASE}/Accounts/${creds.accountSid}/IncomingPhoneNumbers/${numeroId}.json`, {
      method: "POST",
      headers: { Authorization: autorizacao(creds), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ SmsUrl: "" }).toString(),
      signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
    });
    if (res.ok) return { ok: true };
    return { ok: false, detalhe: `${res.status}` };
  } catch (err) {
    return { ok: false, detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro" };
  }
}

/**
 * Confere que o webhook veio do fornecedor: HMAC-SHA1, com a chave da conta,
 * da URL pública EXATA seguida de cada parâmetro do formulário em ordem
 * alfabética de nome (nome + valor, sem separador), em base64.
 *
 * Falha fechado: sem chave, sem cabeçalho ou tamanho diferente → `false`.
 * A URL tem de ser a mesma configurada no fornecedor (esquema, host, caminho
 * e query) — atrás de proxy, a remontada pela base pública, não a do request.
 */
export function assinaturaDoSmsValida(
  authToken: string | null,
  urlPublica: string,
  params: Record<string, string>,
  cabecalho: string | null,
): boolean {
  if (!authToken || !cabecalho) return false;
  const conteudo =
    urlPublica +
    Object.keys(params)
      .sort()
      .map((k) => k + params[k])
      .join("");
  const esperada = createHmac("sha1", authToken).update(conteudo, "utf8").digest("base64");
  const a = Buffer.from(cabecalho, "utf8");
  const b = Buffer.from(esperada, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** O corpo do webhook (form-urlencoded) como mapa simples. Chave repetida: vale a última. */
export function formularioDoWebhook(rawBody: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(rawBody)) out[k] = v;
  return out;
}

const SmsRecebidoSchema = z.object({
  MessageSid: z.string().regex(/^(SM|MM)[0-9a-f]{32}$/i),
  AccountSid: z.string().regex(ACCOUNT_SID),
  From: z.string().regex(E164),
  To: z.string().regex(E164),
  Body: z.string().default(""),
  NumMedia: z.coerce.number().int().min(0).default(0),
});

/** Teto de mídias num MMS, pela documentação do fornecedor. */
const MAX_MIDIAS_POR_MMS = 10;

const ID_DA_MIDIA = /^ME[0-9a-f]{32}$/i;
const ID_DA_MENSAGEM = /^(SM|MM)[0-9a-f]{32}$/i;
const URL_DA_MIDIA = /^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/(AC[0-9a-f]{32})\/Messages\/((?:SM|MM)[0-9a-f]{32})\/Media\/(ME[0-9a-f]{32})$/i;

/**
 * Uma mídia de MMS que chegou. Guarda só os ids, nunca a URL do payload: o
 * download remonta o endereço sobre a API do fornecedor e a conta DA CONEXÃO
 * (`baixarMidiaDoSms`), então um webhook forjado não escolhe para onde a chave
 * da conta vai.
 */
export interface MidiaRecebida {
  mensagemId: string;
  midiaId: string;
  /** O tipo anunciado no webhook. Dica: quem manda é o `content-type` do download. */
  mime: string | null;
}

/** Um SMS que chegou, já no vocabulário do CRM. */
export interface SmsRecebido {
  /** Id do fornecedor — a chave do `unique (org, external_id)` em `messages`. */
  externalId: string;
  contaId: string;
  /** Telefone de quem mandou (E.164) — é por ele que o contato é casado. */
  de: string;
  /** O número da empresa que recebeu (E.164) — tem de ser o da conexão. */
  para: string;
  texto: string;
  /** Quantas mídias o fornecedor disse que vieram (`NumMedia`). */
  quantidadeDeMidias: number;
  /** As mídias que passaram na conferência (conta e mensagem iguais às do SMS). */
  midias: MidiaRecebida[];
}

export type LeituraDoSms =
  | { ok: true; sms: SmsRecebido }
  | { ok: false; campos: string[] };

/**
 * O webhook é um AVISO DE STATUS de uma mensagem que nós enviamos, e não um SMS
 * que chegou? O fornecedor manda os dois para a mesma URL, com a mesma
 * assinatura e quase os mesmos campos (`MessageSid`, `AccountSid`, `From`,
 * `To`); o que separa é o `MessageStatus`, que só o aviso de status traz.
 * `received`/`receiving` são o estado de um SMS que CHEGOU: se um dia vierem
 * no recebimento, continuam sendo mensagem.
 */
export function ehAvisoDeStatus(params: Record<string, string>): boolean {
  const estado = params.MessageStatus;
  return typeof estado === "string" && estado.length > 0 && estado !== "received" && estado !== "receiving";
}

/**
 * Lê o webhook de mensagem recebida. Todo dado de fora passa pelo Zod antes
 * de virar contato e mensagem; o que não bate devolve os campos culpados,
 * para o log dizer o que veio errado em vez de "payload inválido".
 *
 * Aviso de status é recusado aqui também, e não só em quem chama: ele passa
 * pelo schema de SMS recebido (o `Body` tem default) e viraria uma mensagem
 * `inbound` vazia na conversa do contato.
 */
export function lerSmsRecebido(params: Record<string, string>): LeituraDoSms {
  if (ehAvisoDeStatus(params)) return { ok: false, campos: ["MessageStatus"] };
  const r = SmsRecebidoSchema.safeParse(params);
  if (!r.success) {
    return { ok: false, campos: [...new Set(r.error.issues.map((i) => String(i.path[0] ?? "?")))] };
  }
  return {
    ok: true,
    sms: {
      externalId: r.data.MessageSid,
      contaId: r.data.AccountSid,
      de: r.data.From,
      para: r.data.To,
      texto: r.data.Body,
      quantidadeDeMidias: r.data.NumMedia,
      midias: midiasDoWebhook(params, r.data.NumMedia, r.data.AccountSid, r.data.MessageSid),
    },
  };
}

/**
 * As mídias do MMS (`MediaUrl0…`, `MediaContentType0…`). Entra só a URL que é
 * da API do fornecedor, desta conta e desta mensagem; o resto fica de fora e
 * aparece na contagem (`quantidadeDeMidias` maior que `midias.length`).
 */
function midiasDoWebhook(
  params: Record<string, string>,
  quantidade: number,
  contaId: string,
  mensagemId: string,
): MidiaRecebida[] {
  const midias: MidiaRecebida[] = [];
  for (let i = 0; i < Math.min(quantidade, MAX_MIDIAS_POR_MMS); i++) {
    const m = URL_DA_MIDIA.exec(params[`MediaUrl${i}`] ?? "");
    if (!m) continue;
    if (m[1]!.toLowerCase() !== contaId.toLowerCase() || m[2]!.toLowerCase() !== mensagemId.toLowerCase()) continue;
    const mime = (params[`MediaContentType${i}`] ?? "").split(";")[0]!.trim().toLowerCase();
    midias.push({ mensagemId: m[2]!, midiaId: m[3]!, mime: /^[a-z]+\/[a-z0-9.+-]+$/.test(mime) ? mime : null });
  }
  return midias;
}

const PREFIXO_DA_MIDIA = "sms-media:";

/** O que vai em `messages.media_url`: uma referência, não um endereço. */
export function referenciaDaMidia(midia: Pick<MidiaRecebida, "mensagemId" | "midiaId">): string {
  return `${PREFIXO_DA_MIDIA}${midia.mensagemId}/${midia.midiaId}`;
}

/** Lê a referência de volta, ou `null` quando não é uma referência de mídia de SMS. */
export function lerReferenciaDaMidia(ref: string): Pick<MidiaRecebida, "mensagemId" | "midiaId"> | null {
  if (!ref.startsWith(PREFIXO_DA_MIDIA)) return null;
  const [mensagemId, midiaId, ...resto] = ref.slice(PREFIXO_DA_MIDIA.length).split("/");
  if (resto.length > 0 || !mensagemId || !midiaId) return null;
  if (!ID_DA_MENSAGEM.test(mensagemId) || !ID_DA_MIDIA.test(midiaId)) return null;
  return { mensagemId, midiaId };
}

/** `image`, `video`, `audio` ou `document`, o vocabulário de `messages.type`. */
export function tipoDaMidia(mime: string | null): "image" | "video" | "audio" | "document" {
  const base = (mime ?? "").split("/")[0];
  return base === "image" || base === "video" || base === "audio" ? base : "document";
}

/**
 * Baixa uma mídia de MMS. O primeiro pedido vai à API do fornecedor, na conta
 * da conexão, com a chave; ela responde com um redirecionamento para onde o
 * arquivo mora. O segundo pedido vai SEM a chave, e só depois de o destino
 * passar pelas guardas de rede do repositório (esquema, faixa privada, DNS).
 * Seguir o redirecionamento no automático levaria o cabeçalho de autorização
 * junto num runtime que não o derrube.
 */
export async function baixarMidiaDoSms(
  creds: SmsCredentials,
  ref: string,
  hintMime: string | null = null,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchedMedia> {
  if (!ACCOUNT_SID.test(creds.accountSid)) throw new Error("sms_media_conta_invalida");
  const ids = lerReferenciaDaMidia(ref);
  if (!ids) throw new Error("sms_media_referencia_invalida");

  const url = `${API_BASE}/Accounts/${creds.accountSid}/Messages/${ids.mensagemId}/Media/${ids.midiaId}`;
  const primeira = await fetchImpl(url, {
    headers: { Authorization: autorizacao(creds) },
    redirect: "manual",
    signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
  });

  let resposta = primeira;
  if (primeira.status >= 300 && primeira.status < 400) {
    const destino = primeira.headers.get("location");
    if (!destino) throw new Error(`sms_media_${primeira.status}_sem_destino`);
    const absoluto = new URL(destino, url).toString();
    assertSafeOutboundUrl(absoluto);
    await assertDestinoResolvidoSeguro(new URL(absoluto).hostname);
    resposta = await fetchImpl(absoluto, { redirect: "error", signal: AbortSignal.timeout(TETO_DE_ESPERA_MS) });
  }
  if (!resposta.ok) throw new Error(`sms_media_${resposta.status}`);

  const declarado = Number(resposta.headers.get("content-length") ?? "0");
  if (declarado > MAX_MEDIA_BYTES) throw new MediaTooLargeError();
  const buffer = Buffer.from(await resposta.arrayBuffer());
  if (buffer.byteLength > MAX_MEDIA_BYTES) throw new MediaTooLargeError();

  const mime = resposta.headers.get("content-type")?.split(";")[0]?.trim() || hintMime || "application/octet-stream";
  return { buffer, mime };
}

const AvisoDeStatusSchema = z.object({
  MessageSid: z.string().regex(/^(SM|MM)[0-9a-f]{32}$/i),
  AccountSid: z.string().regex(ACCOUNT_SID),
  // No aviso de status o remetente é o número DA EMPRESA (quem enviou).
  From: z.string().regex(E164),
  MessageStatus: z.string().min(1),
  ErrorCode: z.coerce.number().int().optional(),
});

/** O desfecho de um envio, já no vocabulário de `messages.status`. */
export type DesfechoDoEnvio = "sent" | "delivered" | "failed";

/** O aviso de status, já no vocabulário do CRM. */
export interface AvisoDeStatus {
  /** Id do fornecedor da mensagem que NÓS enviamos (`messages.external_id`). */
  externalId: string;
  contaId: string;
  /** O número da empresa que enviou — tem de ser o da conexão. */
  de: string;
  /** `null` = estado intermediário (na fila, enviando): nada a gravar. */
  desfecho: DesfechoDoEnvio | null;
  /** Só no `failed`: a categoria da recusa e o código do fornecedor. */
  motivo: MotivoDaRecusa | null;
  codigo: number | null;
}

/**
 * Estado do fornecedor → desfecho. `queued`, `accepted`, `sending` e
 * `scheduled` são caminho, não desfecho; `read` só existe no WhatsApp do
 * fornecedor, que este canal não usa.
 */
function desfechoDoEstado(estado: string): DesfechoDoEnvio | null {
  if (estado === "sent") return "sent";
  if (estado === "delivered") return "delivered";
  if (estado === "undelivered" || estado === "failed" || estado === "canceled") return "failed";
  return null;
}

export type LeituraDoAviso = { ok: true; aviso: AvisoDeStatus } | { ok: false; campos: string[] };

/** Lê o aviso de status pelo Zod, como `lerSmsRecebido` faz com o SMS recebido. */
export function lerAvisoDeStatus(params: Record<string, string>): LeituraDoAviso {
  const r = AvisoDeStatusSchema.safeParse(params);
  if (!r.success) {
    return { ok: false, campos: [...new Set(r.error.issues.map((i) => String(i.path[0] ?? "?")))] };
  }
  const desfecho = desfechoDoEstado(r.data.MessageStatus);
  const codigo = r.data.ErrorCode ?? null;
  return {
    ok: true,
    aviso: {
      externalId: r.data.MessageSid,
      contaId: r.data.AccountSid,
      de: r.data.From,
      desfecho,
      motivo: desfecho === "failed" ? motivoDaRecusa(codigo, 0) : null,
      codigo: desfecho === "failed" ? codigo : null,
    },
  };
}

/**
 * Alfabeto GSM-7 (básico + extensão). Fora dele — emoji, acento que não está
 * na tabela — a mensagem inteira vira UCS-2 e o tamanho por parte cai de 160
 * para 70. Caractere da extensão ocupa duas posições.
 */
const GSM_BASICO =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENSAO = "^{}\\[~]|€\f";

/**
 * Em quantas partes (e portanto quantas cobranças) o texto sai. Uma parte
 * sozinha leva 160 (GSM-7) ou 70 (UCS-2); emendadas, 153 ou 67, porque o
 * cabeçalho de junção ocupa espaço.
 */
export function partesDoSms(texto: string): { partes: number; codificacao: "gsm7" | "ucs2" } {
  let unidades = 0;
  let gsm = true;
  for (const c of texto) {
    if (GSM_BASICO.includes(c)) unidades += 1;
    else if (GSM_EXTENSAO.includes(c)) unidades += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (!gsm) {
    // UCS-2 conta em unidades de 16 bits: emoji fora do plano básico ocupa duas.
    const u16 = texto.length;
    return { partes: u16 <= 70 ? 1 : Math.ceil(u16 / 67), codificacao: "ucs2" };
  }
  if (unidades === 0) return { partes: 0, codificacao: "gsm7" };
  return { partes: unidades <= 160 ? 1 : Math.ceil(unidades / 153), codificacao: "gsm7" };
}
