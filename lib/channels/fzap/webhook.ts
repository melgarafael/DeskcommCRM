import { timingSafeEqual } from "node:crypto";
import { z } from "zod";

export type FzapEventType =
  | "Message"
  | "Receipt"
  | "ReadReceipt"
  | "Connected"
  | "Disconnected"
  | "MediaRetry"
  | "desconhecido";

const TIPOS: readonly FzapEventType[] = [
  "Message",
  "Receipt",
  "ReadReceipt",
  "Connected",
  "Disconnected",
  "MediaRetry",
];

export interface FzapEnvelope {
  tipo: FzapEventType;
  evento: Record<string, unknown>;
  extras: Record<string, unknown>;
  token: string | null;
  instanceName: string | null;
  raw: Record<string, unknown>;
}

export type LeituraFzap =
  | { ok: true; envelope: FzapEnvelope }
  | { ok: false; motivo: "json_invalido" | "contrato"; campos: string[] };

const objeto = z.record(z.string(), z.unknown());

function classificar(tipo: unknown): FzapEventType {
  return typeof tipo === "string" && (TIPOS as readonly string[]).includes(tipo)
    ? (tipo as FzapEventType)
    : "desconhecido";
}

function extrairExtras(raw: Record<string, unknown>): Record<string, unknown> {
  const { type: _t, event: _e, token: _tok, instanceName: _i, ...resto } = raw;
  return resto;
}

function pareceForm(rawBody: string, headers: Headers): boolean {
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  return (
    contentType.includes("application/x-www-form-urlencoded") ||
    (!rawBody.trimStart().startsWith("{") && /(^|&)jsonData=/.test(rawBody))
  );
}

export function lerEntregaFzap(rawBody: string, headers: Headers): LeituraFzap {
  if (pareceForm(rawBody, headers)) {
    const form = new URLSearchParams(rawBody);
    const jsonData = form.get("jsonData");
    if (!jsonData) return { ok: false, motivo: "contrato", campos: ["jsonData"] };
    let evento: unknown;
    try {
      evento = JSON.parse(jsonData);
    } catch {
      return { ok: false, motivo: "json_invalido", campos: ["jsonData"] };
    }
    if (!objeto.safeParse(evento).success) return { ok: false, motivo: "contrato", campos: ["jsonData"] };
    const file = form.get("file");
    return {
      ok: true,
      envelope: {
        tipo: classificar(form.get("type")),
        evento: evento as Record<string, unknown>,
        extras: file ? { file } : {},
        token: form.get("token"),
        instanceName: form.get("instanceName"),
        raw: Object.fromEntries(form.entries()),
      },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { ok: false, motivo: "json_invalido", campos: ["rawBody"] };
  }
  if (!objeto.safeParse(json).success) return { ok: false, motivo: "contrato", campos: ["rawBody"] };
  const raw = json as Record<string, unknown>;

  // Envelope A: { type, event, ...extras, token }
  if (typeof raw.type === "string" && raw.event !== undefined) {
    if (!objeto.safeParse(raw.event).success) return { ok: false, motivo: "contrato", campos: ["event"] };
    return {
      ok: true,
      envelope: {
        tipo: classificar(raw.type),
        evento: raw.event as Record<string, unknown>,
        extras: extrairExtras(raw),
        token: typeof raw.token === "string" && raw.token ? raw.token : null,
        instanceName: typeof raw.instanceName === "string" ? raw.instanceName : null,
        raw,
      },
    };
  }

  // Envelope B (webhook.md): { event, timestamp, instanceId, data }
  if (typeof raw.event === "string" && objeto.safeParse(raw.data).success) {
    const data = raw.data as Record<string, unknown>;
    const interno = objeto.safeParse(data.message).success ? (data.message as Record<string, unknown>) : data;
    return {
      ok: true,
      envelope: {
        tipo: classificar(raw.event),
        evento: interno,
        extras: extrairExtras(raw),
        token: typeof raw.token === "string" && raw.token ? raw.token : null,
        instanceName: typeof raw.instanceId === "string" ? raw.instanceId : null,
        raw,
      },
    };
  }

  return { ok: false, motivo: "contrato", campos: ["type", "event"] };
}

function iguaisEmTempoConstante(a: string, b: string): boolean {
  if (a.length < 16 || b.length < 16) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Hipótese de desenho: o FZAP entrega `headers` customizados no POST. Enquanto a
 * Task 12 não medir, o fallback pelo `token` do corpo fica DESLIGADO.
 */
export const FZAP_ACEITA_TOKEN_DO_CORPO = false;

export function verifyFzapInbound(input: {
  rawBody: string;
  headers: Headers;
  secret: string | null;
  instanceToken?: string | null;
  aceitaTokenDoCorpo?: boolean;
}): boolean {
  const secret = input.secret ?? "";
  if (secret.length < 16) return false;
  const header = input.headers.get("x-fzap-secret");
  if (header !== null) return iguaisEmTempoConstante(header, secret);
  if (!input.aceitaTokenDoCorpo) return false;
  const token = input.instanceToken ?? "";
  if (token.length < 16) return false;
  const leitura = lerEntregaFzap(input.rawBody, input.headers);
  if (!leitura.ok || !leitura.envelope.token) return false;
  return iguaisEmTempoConstante(leitura.envelope.token, token);
}

const CHAVES_SENSIVEIS = new Set(["token", "secret", "authorization", "x-fzap-secret"]);

function redigirObjeto(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(redigirObjeto);
  if (!valor || typeof valor !== "object") return valor;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
    out[k] = CHAVES_SENSIVEIS.has(k.toLowerCase()) && typeof v === "string" ? "[redigido]" : redigirObjeto(v);
  }
  return out;
}

const PADRAO_CHAVE_SENSIVEL =
  /("?(?:token|secret|authorization|x-fzap-secret)"?\s*[:=]\s*"?)([^"&\s,}]+)/gi;
const PADRAO_BEARER = /\bBearer\s+[^\s"',}]+/gi;

/**
 * Redação defensiva para corpo que não parseia (JSON quebrado ou `jsonData`
 * inválido): não há estrutura para percorrer, então os pares chave/valor
 * sensíveis são mascarados por regex antes de arquivar.
 */
function redigirTextoBruto(texto: string): string {
  return texto
    .replace(PADRAO_BEARER, "Bearer [redigido]")
    .replace(PADRAO_CHAVE_SENSIVEL, (_match: string, prefixo: string) => `${prefixo}[redigido]`);
}

export function redigirEntregaFzap(
  rawBody: string,
  headers: Headers,
): { rawBody: string; headers: Record<string, string> } {
  const headersSeguros: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    if (CHAVES_SENSIVEIS.has(chave.toLowerCase())) return;
    headersSeguros[chave] = valor;
  });
  if (pareceForm(rawBody, headers)) {
    const form = new URLSearchParams(rawBody);
    for (const chave of Array.from(form.keys())) {
      if (CHAVES_SENSIVEIS.has(chave.toLowerCase())) form.set(chave, "[redigido]");
    }
    const jd = form.get("jsonData");
    if (jd) {
      try {
        form.set("jsonData", JSON.stringify(redigirObjeto(JSON.parse(jd))));
      } catch {
        // jsonData inválido: sem estrutura para percorrer, redige por regex.
        form.set("jsonData", redigirTextoBruto(jd));
      }
    }
    return { rawBody: form.toString(), headers: headersSeguros };
  }
  try {
    return { rawBody: JSON.stringify(redigirObjeto(JSON.parse(rawBody))), headers: headersSeguros };
  } catch {
    return { rawBody: redigirTextoBruto(rawBody), headers: headersSeguros };
  }
}
