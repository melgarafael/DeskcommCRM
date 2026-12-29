/**
 * CLIENTE DA API DE ADQUIRÊNCIA DO MONOBANK (Ucrânia) — criar a fatura e relê-la.
 *
 * Documentação: https://api.monobank.ua/docs/acquiring.html
 *
 * ─── Três regras que não são estilo ─────────────────────────────────────────
 *
 * 1. NUNCA repetir o POST sozinho. Um tempo esgotado não diz se o banco criou a
 *    fatura; repetir é oferecer ao cliente duas cobranças do mesmo pedido.
 * 2. O endereço é FIXO e redirect é erro: o cabeçalho leva o token do lojista.
 * 3. Erro não carrega token, corpo nem a mensagem da rede: vai para log.
 *
 * ─── Quem diz que pagou ─────────────────────────────────────────────────────
 *
 * `consultarFatura`. O aviso do banco é só o sinal para reler (doc 232 A).
 */
import { createPublicKey, verify } from "node:crypto";

import { z } from "zod";

import type { SituacaoDoRecebimento } from "./vocabulario";

const BASE = "https://api.monobank.ua";
/** ISO 4217 numérico da hryvnia, o que a API espera em `ccy`. */
const CCY_UAH = 980;
const TEMPO_LIMITE_MS = 10_000;

export type MotivoDaMono = "token_recusado" | "pedido_recusado" | "indisponivel" | "resposta_invalida";

export class ErroDaMono extends Error {
  constructor(
    readonly motivo: MotivoDaMono,
    readonly status: number | null = null,
  ) {
    super(`monobank: ${motivo}${status === null ? "" : ` (HTTP ${status})`}`);
    this.name = "ErroDaMono";
  }
}

export interface EntradaDaFatura {
  /** Em copiykas: a menor unidade, como os `_cents` do repo. */
  valorCents: number;
  /** O id do recebimento no CRM: volta na releitura. */
  referencia: string;
  /** O que o cliente lê na tela de pagamento. */
  destino: string;
  urlDoAviso: string;
  /** A cesta do cupom fiscal (ПРРО); o banco a exige quando a fiscalização está ligada. */
  itens?: ItemDaCesta[];
}

export interface ItemDaCesta {
  name: string;
  qty: number;
  /** Preço unitário em copiykas. */
  sum: number;
  total?: number;
  code: string;
  tax?: number[];
}

const faturaCriada = z.object({
  invoiceId: z.string().min(1).max(128),
  pageUrl: z.url({ protocol: /^https$/ }),
});

const faturaLida = z.object({
  invoiceId: z.string().min(1).max(128),
  status: z.string().min(1).max(32),
  amount: z.number().int(),
  ccy: z.number().int(),
  reference: z.string().optional(),
});

export async function criarFatura(token: string, entrada: EntradaDaFatura, fetcher: typeof fetch = fetch) {
  const lida = await chamar(faturaCriada, token, fetcher, "/api/merchant/invoice/create", {
    amount: entrada.valorCents,
    ccy: CCY_UAH,
    merchantPaymInfo: {
      reference: entrada.referencia,
      destination: entrada.destino,
      ...(entrada.itens ? { basketOrder: entrada.itens } : {}),
    },
    webHookUrl: entrada.urlDoAviso,
  });
  return { faturaId: lida.invoiceId, linkDePagamento: lida.pageUrl };
}

export async function consultarFatura(token: string, faturaId: string, fetcher: typeof fetch = fetch) {
  const caminho = `/api/merchant/invoice/status?invoiceId=${encodeURIComponent(faturaId)}`;
  const lida = await chamar(faturaLida, token, fetcher, caminho);
  if (lida.invoiceId !== faturaId) throw new ErroDaMono("resposta_invalida");
  return {
    faturaId: lida.invoiceId,
    situacao: situacaoDaMono(lida.status),
    valorCents: lida.amount,
    // Só emitimos em UAH; outra moeda volta como o código numérico e não bate.
    moeda: lida.ccy === CCY_UAH ? "UAH" : String(lida.ccy),
    referencia: lida.reference ?? null,
  };
}

/** A chave pública do lojista (base64 de um PEM), com que o banco assina os avisos. */
export async function chavePublica(token: string, fetcher: typeof fetch = fetch): Promise<string> {
  const lida = await chamar(z.object({ key: z.string().min(1).max(4096) }), token, fetcher, "/api/merchant/pubkey");
  return lida.key;
}

/** `X-Sign`: ECDSA sobre SHA-256 dos BYTES do corpo, assinatura em DER/base64. */
export function assinaturaValida(chave: string, xSign: string | null, corpo: Buffer): boolean {
  if (!xSign) return false;
  try {
    const publica = createPublicKey(Buffer.from(chave, "base64").toString("utf8"));
    return verify("sha256", corpo, publica, Buffer.from(xSign, "base64"));
  } catch {
    return false;
  }
}

/** Situação do banco → vocabulário do recebimento. Desconhecida nunca vira paga. */
export function situacaoDaMono(status: string): SituacaoDoRecebimento {
  if (status === "success") return "paga";
  if (status === "expired") return "expirada";
  if (status === "reversed") return "estornada";
  // `failure` fica pendente: o recebimento não tem estado "recusado", e não foi
  // medido se o mesmo link aceita nova tentativa.
  return "pendente";
}

async function chamar<T>(
  forma: z.ZodType<T>,
  token: string,
  fetcher: typeof fetch,
  caminho: string,
  corpo?: unknown,
): Promise<T> {
  let resposta: Response;
  let json: unknown;
  try {
    resposta = await fetcher(`${BASE}${caminho}`, {
      method: corpo === undefined ? "GET" : "POST",
      headers: { "X-Token": token, ...(corpo === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
      redirect: "error",
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
    json = await resposta.json().catch(() => null);
  } catch {
    throw new ErroDaMono("indisponivel");
  }
  if (!resposta.ok) {
    const { status } = resposta;
    if (status === 401 || status === 403) throw new ErroDaMono("token_recusado", status);
    throw new ErroDaMono(status === 429 || status >= 500 ? "indisponivel" : "pedido_recusado", status);
  }
  const lida = forma.safeParse(json);
  if (!lida.success) throw new ErroDaMono("resposta_invalida", resposta.status);
  return lida.data;
}
