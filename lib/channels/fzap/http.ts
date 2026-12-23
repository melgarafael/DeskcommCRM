import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { z } from "zod";

const RESPOSTA = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.unknown().optional(),
  code: z.number().optional(),
});

export type FzapMotivo =
  | "credencial"
  | "desconectado"
  | "destino_invalido"
  | "desacelerar"
  | "contrato"
  | "rede"
  | "redirecionamento";

export type FzapResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; motivo: FzapMotivo; detalhe: string };

export function normalizarBaseUrl(valor: string): string | null {
  const bruto = valor.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  try {
    assertSafeOutboundUrl(url.toString());
  } catch {
    return null;
  }
  return bruto;
}

function motivoPorStatus(status: number): FzapMotivo {
  if (status === 401 || status === 403) return "credencial";
  if (status === 409) return "desconectado";
  if (status === 422) return "destino_invalido";
  if (status === 429) return "desacelerar";
  if (status >= 300 && status < 400) return "redirecionamento";
  return "rede";
}

function detalheSeguro(valor: unknown, token: string): string {
  const texto = typeof valor === "string" ? valor : "";
  const semSegredo = token ? texto.split(token).join("[redigido]") : texto;
  return semSegredo.replace(/(token|authorization|secret)\s*[:=]\s*\S+/gi, "$1=[redigido]").slice(0, 200);
}

export async function fzapRequest<T>(input: {
  baseUrl: string;
  auth: { kind: "instance"; token: string } | { kind: "admin"; token: string };
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FzapResult<T>> {
  const base = normalizarBaseUrl(input.baseUrl);
  if (!base) return { ok: false, status: 0, motivo: "contrato", detalhe: "base_url_invalida" };
  if (!input.auth.token) return { ok: false, status: 0, motivo: "credencial", detalhe: "token_ausente" };
  const destino = `${base}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (input.auth.kind === "instance") headers.token = input.auth.token;
  else headers.Authorization = input.auth.token;
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = {
    method: input.method,
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
    signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    redirect: "manual",
  };
  let res: Response;
  try {
    if (input.fetchImpl) {
      res = await input.fetchImpl(destino, init);
    } else {
      const url = new URL(destino);
      const enderecos = await assertDestinoResolvidoSeguro(url.hostname);
      res = await fetchNoEnderecoConferido(url, init, enderecos);
    }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      motivo: "rede",
      detalhe: detalheSeguro(err instanceof Error ? err.message : "", input.auth.token) || "erro_desconhecido",
    };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, status: res.status, motivo: "redirecionamento", detalhe: "redirect_recusado" };
  }
  const json = (await res.json().catch(() => null)) as unknown;
  const parsed = RESPOSTA.safeParse(json);
  if (!res.ok) {
    const erro = parsed.success ? (parsed.data.error ?? parsed.data.code) : null;
    return {
      ok: false,
      status: res.status,
      motivo: motivoPorStatus(res.status),
      detalhe: detalheSeguro(erro, input.auth.token) || res.statusText.slice(0, 200),
    };
  }
  if (!parsed.success || parsed.data.success !== true) {
    return { ok: false, status: res.status, motivo: "contrato", detalhe: "resposta_sem_sucesso" };
  }
  return { ok: true, status: res.status, data: parsed.data.data as T };
}
