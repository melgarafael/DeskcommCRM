/**
 * A conversa com a API HTTP do provedor hospedado de QR (#4917, fatia F1).
 *
 * Este arquivo é o ÚNICO lugar que conhece caminhos, cabeçalhos e formato das
 * respostas do provedor. Tudo aqui é função pura ou `fetch` com teto de espera —
 * sem banco. A credencial chega pronta de quem chama e nunca entra em mensagem
 * de erro: a mensagem pode ir para `messages.error_message` e para o log.
 */
import type { ChannelQrConnectResult } from "../types";
import type { UazapiCredentials } from "./credentials";

/** Teto de espera: provedor pendurado não pode pendurar o turno do agente junto. */
const TETO_DE_ESPERA_MS = 20_000;

/** Dígitos internacionais sem `+` — mesma forma que o envio por QR já usa. */
const NUMERO_DIGITOS = /^[1-9]\d{7,14}$/;

export type MotivoDaRecusaUazapi = "credencial" | "desacelerar" | "outro";

/** Erro do provedor já classificado; o texto nunca carrega o token. */
export class UazapiRecusado extends Error {
  readonly motivo: MotivoDaRecusaUazapi;
  readonly httpStatus: number;

  constructor(motivo: MotivoDaRecusaUazapi, httpStatus: number, detalhe: string) {
    super(`uazapi_recusado: ${httpStatus} ${detalhe}`.slice(0, 300));
    this.name = "UazapiRecusado";
    this.motivo = motivo;
    this.httpStatus = httpStatus;
  }
}

function objeto(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function motivoPorStatus(status: number): MotivoDaRecusaUazapi {
  if (status === 401 || status === 403) return "credencial";
  if (status === 429) return "desacelerar";
  return "outro";
}

async function chamar(
  creds: UazapiCredentials,
  caminho: string,
  init: { method: "GET" | "POST"; body?: unknown },
  fetchImpl: typeof fetch,
): Promise<Response> {
  const headers: Record<string, string> = {
    token: creds.token,
    Accept: "application/json",
  };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  return fetchImpl(`${creds.baseUrl}${caminho}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(TETO_DE_ESPERA_MS),
  });
}

async function corpoJson(res: Response): Promise<Record<string, unknown> | null> {
  const json = await res.json().catch(() => null);
  return objeto(json);
}

/**
 * Envia texto para um número. Devolve o id da mensagem no provedor ou LANÇA
 * `UazapiRecusado`. Valida o destino antes de sair da máquina; recusa de
 * credencial (401/403) é da CONEXÃO, não da mensagem.
 */
export async function enviarTextoUazapi(
  creds: UazapiCredentials,
  input: { numero: string; texto: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string }> {
  if (!NUMERO_DIGITOS.test(input.numero)) {
    throw new UazapiRecusado("outro", 0, "numero_fora_do_formato");
  }
  if (input.texto.trim().length === 0) {
    throw new UazapiRecusado("outro", 0, "texto_vazio");
  }

  let res: Response;
  try {
    res = await chamar(
      creds,
      "/send/text",
      { method: "POST", body: { number: input.numero, text: input.texto } },
      fetchImpl,
    );
  } catch (err) {
    throw new Error(`uazapi_transporte: ${err instanceof Error ? err.message.slice(0, 160) : "erro_desconhecido"}`);
  }

  const json = await corpoJson(res);
  if (!res.ok) throw new UazapiRecusado(motivoPorStatus(res.status), res.status, `HTTP ${res.status}`);

  const id = extrairIdDaResposta(json);
  if (!id) throw new UazapiRecusado("outro", res.status, "resposta_sem_id");
  return { id };
}

/** O id pode vir na raiz, em `data`, em `key` ou em `response` — o provedor varia. */
export function extrairIdDaResposta(json: unknown): string | null {
  const raiz = objeto(json);
  if (!raiz) return null;
  const data = objeto(raiz.data);
  const response = objeto(raiz.response);
  const key = objeto(raiz.key) ?? objeto(data?.key);
  const message = objeto(raiz.message) ?? objeto(data?.message);
  const candidatos = [
    raiz.id,
    raiz.messageid,
    raiz.messageId,
    data?.id,
    data?.messageid,
    data?.messageId,
    response?.id,
    key?.id,
    message?.id,
  ];
  for (const c of candidatos) {
    const s = texto(c);
    if (s) return s;
  }
  return null;
}

/**
 * Pede um QR Code novo (ou o código de pareamento, quando o telefone é dado).
 * O provedor devolve `qrcode` em data URL/base64; aqui só se traduz o campo.
 */
export async function conectarQrUazapi(
  creds: UazapiCredentials,
  input: { telefone?: string | null } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelQrConnectResult> {
  const telefone = input.telefone?.replace(/\D/g, "") ?? "";
  const body = telefone ? { phone: telefone } : {};

  let res: Response;
  try {
    res = await chamar(creds, "/instance/connect", { method: "POST", body }, fetchImpl);
  } catch (err) {
    throw new Error(`uazapi_transporte: ${err instanceof Error ? err.message.slice(0, 160) : "erro_desconhecido"}`);
  }

  const json = await corpoJson(res);
  if (!res.ok) throw new UazapiRecusado(motivoPorStatus(res.status), res.status, `HTTP ${res.status}`);

  const instancia = objeto(json?.instance);
  const qr = texto(json?.qrcode) ?? texto(json?.qr) ?? texto(instancia?.qrcode);
  const pairCode =
    texto(json?.paircode) ?? texto(json?.pairCode) ?? texto(json?.code) ?? texto(instancia?.paircode);
  const status = texto(json?.status) ?? texto(json?.state) ?? texto(instancia?.status);
  const detail = texto(json?.detail) ?? texto(json?.message) ?? null;
  return { qr, pairCode, status, detail };
}

/** Estado bruto da instância no provedor, ou a classificação da falha da sonda. */
export type EstadoDaInstanciaUazapi =
  | { ok: true; status: string | null }
  | { ok: false; motivo: "credencial" | "inalcancavel"; detalhe: string };

export async function estadoDaInstanciaUazapi(
  creds: UazapiCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<EstadoDaInstanciaUazapi> {
  let res: Response;
  try {
    res = await chamar(creds, "/instance/status", { method: "GET" }, fetchImpl);
  } catch (err) {
    return {
      ok: false,
      motivo: "inalcancavel",
      detalhe: err instanceof Error ? err.message.slice(0, 160) : "erro_desconhecido",
    };
  }
  const json = await corpoJson(res);
  if (res.status === 401 || res.status === 403) {
    return { ok: false, motivo: "credencial", detalhe: `HTTP ${res.status}` };
  }
  if (!res.ok) return { ok: false, motivo: "inalcancavel", detalhe: `HTTP ${res.status}` };
  const instancia = objeto(json?.instance);
  const status =
    texto(instancia?.status) ??
    texto(instancia?.state) ??
    texto(json?.status) ??
    texto(json?.state) ??
    texto(json?.connectionStatus);
  return { ok: true, status };
}

/** Desconecta o aparelho no provedor sem apagar a instância. */
export async function desconectarInstanciaUazapi(
  creds: UazapiCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  let res: Response;
  try {
    res = await chamar(creds, "/instance/disconnect", { method: "POST", body: {} }, fetchImpl);
  } catch (err) {
    throw new Error(`uazapi_transporte: ${err instanceof Error ? err.message.slice(0, 160) : "erro_desconhecido"}`);
  }
  if (!res.ok) throw new UazapiRecusado(motivoPorStatus(res.status), res.status, `HTTP ${res.status}`);
}

/**
 * Estado do provedor no vocabulário de `channel_sessions.status`.
 * Desconhecido é `null` — não se inventa `FAILED` para um estado novo que o
 * provedor passou a usar.
 */
export function mapearStatusUazapi(bruto: string | null | undefined): string | null {
  if (!bruto) return null;
  const s = bruto.trim().toLowerCase();
  if (["connected", "open", "working", "online"].includes(s)) return "WORKING";
  if (["connecting", "starting", "pairing", "qr", "qrcode", "scan_qr_code", "waiting_qr"].includes(s)) {
    return "SCAN_QR_CODE";
  }
  if (["disconnected", "close", "closed", "stopped", "logout", "stopped_by_user"].includes(s)) {
    return "STOPPED";
  }
  if (["error", "failed", "failure"].includes(s)) return "FAILED";
  return null;
}
