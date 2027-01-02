/**
 * A APPMAX como gateway da EMPRESA que cobra o cliente dela (ADR-0009, #7541).
 *
 * Rascunho inicial, sem alteração no contrato `porta.ts` nem na tela (que
 * depende do seletor do #7447). Pontos ainda pendentes de medição na conta
 * sandbox real e/ou decisão do mantenedor estão marcados com `TODO(#7541)`:
 * - `POST /v1/orders` + `POST /v1/payments/pix` (em vez de `unified-order`,
 *   pois a documentação oficial indica que `unified-order` não aceita
 *   `Idempotency-Key` e repetir cria outro pedido).
 * - `409` (`IDEMPOTENCY_KEY_IN_PROGRESS` ou conflito de idempotência) sobe como
 *   erro inconclusivo (`status: null, transitorio: true`) para que
 *   `nadaFoiCriado()` devolva `false`.
 * - `buscarPorReferencia` ainda devolve `[]` enquanto não sai a decisão sobre
 *   o método opcional de recuperação usando `Idempotency-Key`.
 * - `cancelarCobranca` apenas relê o pedido até confirmar no sandbox se existe
 *   rota de cancelamento para Pix pendente.
 * - `prepararAviso` devolve `{ manual: ... }` (o cadastro do Apphook é feito
 *   no painel com segredo HMAC-SHA256 conferido no cabeçalho `Signature`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { baseDeLoopback, ler } from "@/lib/asaas/transporte";
import { documentoDoPagador } from "@/lib/cobranca/documento";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";
import { ehCodigoPix } from "@/lib/messaging/codigo-pix";

import type {
  AdaptadorDeRecebimento,
  CobrancaLida,
  ContextoDoRecebimento,
  Instrumento,
  MeiosDePagar,
  Modo,
  SituacaoNoGateway,
} from "./porta";

const AUTH_BASE = {
  producao: "https://auth.appmax.com.br",
  teste: "https://auth.sandboxappmax.com.br",
} as const satisfies Record<Modo, string>;

const API_BASE = {
  producao: "https://api.appmax.com.br",
  teste: "https://api.sandboxappmax.com.br",
} as const satisfies Record<Modo, string>;

const TEMPO_LIMITE_MS = 20_000;
const CODIGO_SEGURO = /^[A-Za-z0-9_.:-]{1,80}$/;

const EVENTOS_DO_AVISO = [
  "OrderPaid",
  "OrderApproved",
  "OrderCancelled",
  "OrderRefunded",
  "OrderChargeback",
] as const;

const SITUACAO: Readonly<Record<string, SituacaoNoGateway>> = {
  pendente: "pendente",
  pending: "pendente",
  aprovado: "paga",
  approved: "paga",
  integrado: "paga",
  paid: "paga",
  cancelado: "cancelada",
  cancelled: "cancelada",
  expired: "cancelada",
  recusado_por_risco: "cancelada",
  estorno_pendente: "em_estorno",
  refund_pending: "em_estorno",
  estornado: "estornada",
  refunded: "estornada",
  chargeback: "contestada",
};

const HOUVE_DINHEIRO = new Set<SituacaoNoGateway>(["paga", "em_estorno", "estornada", "contestada"]);

const credencialSchema = z.strictObject({
  ambiente: z.enum(["producao", "teste"]),
  client_id: z.string().trim().min(1),
  client_secret: z.string().trim().min(1),
});
type CredencialAppmax = z.infer<typeof credencialSchema>;

const tokenSchema = z.object({
  access_token: z.string().min(1),
});

const erroSchema = z.object({
  code: z.string().optional(),
  error: z.string().optional(),
});

const pedidoCriadoSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().min(1)]),
  status: z.string().optional(),
  total: z.union([z.number(), z.string()]).optional(),
});

const pixCriadoSchema = z.object({
  pix_emv: z.string().nullish(),
  emv: z.string().nullish(),
  payload: z.string().nullish(),
  qrcode_text: z.string().nullish(),
  pix_qrcode_text: z.string().nullish(),
});

const metadataSchema = z
  .object({
    referencia: z.string().max(200).nullish(),
  })
  .nullish();

const pedidoLidoSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().min(1)]),
  status: z.string(),
  total: z.union([z.number(), z.string()]).nullish(),
  paid_at: z.string().nullish(),
  created_at: z.string().nullish(),
  expiration_date: z.string().nullish(),
  pix_expiration_date: z.string().nullish(),
  pix_emv: z.string().nullish(),
  emv: z.string().nullish(),
  metadata: metadataSchema,
});
type PedidoAppmax = z.infer<typeof pedidoLidoSchema>;

const eventoSchema = z.object({
  event_id: z.string().min(1).max(200).optional(),
  event: z.string().min(1).max(80),
  data: z
    .object({
      id: z.union([z.number().int().positive(), z.string().min(1).max(100)]).nullish(),
      metadata: metadataSchema,
    })
    .nullish(),
});

const idUri = encodeURIComponent;

function lerCredencial(chave: string): CredencialAppmax | null {
  let json: unknown;
  try {
    json = JSON.parse(chave);
  } catch {
    return null;
  }
  const parsed = credencialSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function modoDaChaveAppmax(chave: string): Modo | null {
  return lerCredencial(chave)?.ambiente ?? null;
}

function basesDaConta(ctx: ContextoDoRecebimento, cred: CredencialAppmax): { authBase: string; apiBase: string } {
  if (ctx.baseUrl === undefined) {
    return { authBase: AUTH_BASE[cred.ambiente], apiBase: API_BASE[cred.ambiente] };
  }
  if (!baseDeLoopback(ctx.baseUrl)) {
    throw new Error("base da API da Appmax recusada: só a oficial ou loopback");
  }
  if (cred.ambiente === "producao") {
    throw new ErroDoProvedor(null, "chave_real_fora_da_appmax", false, true);
  }
  const limpa = ctx.baseUrl.replace(/\/+$/, "");
  return { authBase: limpa, apiBase: limpa };
}

function erroDaAppmax(status: number, corpo: unknown): ErroDoProvedor {
  const parsed = erroSchema.safeParse(corpo);
  const bruto = parsed.success ? (parsed.data.code ?? parsed.data.error) : undefined;
  const codigo = bruto !== undefined && CODIGO_SEGURO.test(bruto) ? bruto : undefined;
  if (status === 401) return new ErroDoProvedor(401, "chave_invalida", false, true);
  if (status === 403) return new ErroDoProvedor(403, codigo ?? "sem_permissao", false, true);
  // 409 (ex.: IDEMPOTENCY_KEY_IN_PROGRESS) não garante que nada foi criado:
  // `status: null, transitorio: true` força `nadaFoiCriado(erro) === false`.
  if (status === 409) return new ErroDoProvedor(null, "idempotencia_em_andamento", true);
  if (status === 429) return new ErroDoProvedor(429, "rate_limit", true);
  if (status >= 500) return new ErroDoProvedor(status, "provedor_fora", true);
  return new ErroDoProvedor(status, codigo ?? (status === 404 ? "nao_encontrado" : "recusado"), false);
}

async function requisitar(
  ctx: ContextoDoRecebimento,
  url: string,
  init: {
    method: "GET" | "POST";
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
  },
): Promise<unknown> {
  const buscar = ctx.fetch ?? fetch;
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": `recebimento-na-conversa/${ctx.marca}`,
    ...init.headers,
  };
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  if (body !== undefined) headers["content-type"] = "application/json";

  let res: Response;
  try {
    res = await buscar(url, {
      method: init.method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (e) {
    if (e instanceof ErroDoProvedor) throw e;
    throw new ErroDoProvedor(null, "sem_resposta", true);
  }

  if (res.ok) {
    return await res.json().catch(() => {
      throw new ErroDoProvedor(res.status, "resposta_invalida", false);
    });
  }
  throw erroDaAppmax(res.status, await res.json().catch(() => null));
}

async function obterToken(ctx: ContextoDoRecebimento): Promise<{ token: string; apiBase: string; cred: CredencialAppmax }> {
  const cred = lerCredencial(ctx.chave);
  if (!cred) throw new ErroDoProvedor(null, "sem_chave", false, true);
  const { authBase, apiBase } = basesDaConta(ctx, cred);
  const resposta = await requisitar(ctx, `${authBase}/oauth2/token`, {
    method: "POST",
    body: {
      client_id: cred.client_id,
      client_secret: cred.client_secret,
    },
  });
  return { token: ler(tokenSchema, resposta).access_token, apiBase, cred };
}

function centavosDeValor(valor: number | string | null | undefined, fallbackCents = 0): number {
  if (valor == null) return fallbackCents;
  const numero = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(numero)) return fallbackCents;
  return Math.round(numero * 100);
}

function dataCivil(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const m = /^\d{4}-\d{2}-\d{2}/.exec(valor);
  return m ? m[0] : null;
}

function cobrancaLida(p: PedidoAppmax, valorFallbackCents = 0, venceFallback = ""): CobrancaLida {
  const chaveSituacao = p.status.trim().toLowerCase();
  const situacao = SITUACAO[chaveSituacao] ?? "desconhecida";
  if (situacao === "desconhecida") {
    logger.warn("pagamentos.appmax.situacao_desconhecida", { situacao: p.status.slice(0, 40) });
  }
  const cobradoCents = centavosDeValor(p.total, valorFallbackCents);
  const entrou = HOUVE_DINHEIRO.has(situacao);
  const provedorRef = String(p.id);
  const vence =
    dataCivil(p.expiration_date) ||
    dataCivil(p.pix_expiration_date) ||
    venceFallback ||
    dataCivil(p.created_at) ||
    "";
  return {
    provedorRef,
    referencia: p.metadata?.referencia ?? null,
    situacao,
    cobradoCents,
    pagoCents: entrou ? cobradoCents : 0,
    estornadoCents: situacao === "estornada" ? cobradoCents : 0,
    pagamentos: entrou ? [provedorRef] : [],
    pagoNoDia: entrou ? dataCivil(p.paid_at) : null,
    venceNoDia: vence,
  };
}

function extrairPixValido(candidato: string | null | undefined): string | null {
  if (!candidato) return null;
  const codigo = candidato.trim();
  if (ehCodigoPix(codigo)) return codigo;
  logger.warn("pagamentos.appmax.codigo_pix_recusado", { motivo: "nao_confere" });
  return null;
}

async function lerPedidoCru(
  ctx: ContextoDoRecebimento,
  apiBase: string,
  token: string,
  provedorRef: string,
): Promise<PedidoAppmax | null> {
  try {
    const resposta = await requisitar(ctx, `${apiBase}/v1/orders/${idUri(provedorRef)}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    return ler(pedidoLidoSchema, resposta);
  } catch (e) {
    if (e instanceof ErroDoProvedor && e.status === 404) return null;
    throw e;
  }
}

function assinaturaValida(corpoCru: string, headers: Headers, segredo: string): boolean {
  const recebida = headers.get("signature")?.trim();
  if (!recebida || !segredo || !/^[0-9a-f]{64}$/i.test(recebida)) return false;
  const esperadaHex = createHmac("sha256", segredo).update(corpoCru, "utf8").digest("hex");
  const bufRecebida = Buffer.from(recebida, "hex");
  const bufEsperada = Buffer.from(esperadaHex, "hex");
  return bufRecebida.length === bufEsperada.length && timingSafeEqual(bufRecebida, bufEsperada);
}

const pixCobranca: Instrumento = {
  id: "pix_cobranca",
  formas: ["pix"],
  dadosDoPagador: ["documento"],
  devolveLink: false,
  devolveCopiaECola: true,
  validade: "dia",
  usoUnico: true,
  // TODO(#7541): confirmar no sandbox se existe endpoint para cancelar Pix pendente.
  cancelavel: false,
  // TODO(#7541): depende da decisão do mantenedor sobre recuperação por Idempotency-Key.
  conciliavel: false,
  minimoCents: 100,

  async faltaDoPagador(_ctx, pagador) {
    if (pagador.documento === null) return "documento";
    return documentoDoPagador(pagador.documento) === null ? "documento_invalido" : null;
  },

  async criarCobranca(ctx, pedido) {
    if (pedido.pagador.documento === null) throw new ErroDoProvedor(null, "documento_obrigatorio", false);
    const cpfCnpj = documentoDoPagador(pedido.pagador.documento);
    if (cpfCnpj === null) throw new ErroDoProvedor(null, "documento_invalido", false);

    const { token, apiBase } = await obterToken(ctx);
    const authHeader = { authorization: `Bearer ${token}` };

    // TODO(#7541): confirmar no sandbox o comportamento sem e-mail do comprador e
    // qual IP enviar numa chamada originada pelo servidor.
    const pedidoCriado = ler(
      pedidoCriadoSchema,
      await requisitar(ctx, `${apiBase}/v1/orders`, {
        method: "POST",
        headers: { ...authHeader, "Idempotency-Key": `appmax-order-${pedido.referencia}` },
        body: {
          total: pedido.valorCents / 100,
          products: [
            {
              sku: pedido.referencia,
              name: pedido.descricao,
              qty: 1,
              price: pedido.valorCents / 100,
            },
          ],
          document_number: cpfCnpj,
          metadata: {
            referencia: pedido.referencia,
            contato_ref: pedido.pagador.contatoRef,
          },
        },
      }),
    );

    const provedorRef = String(pedidoCriado.id);
    let pixCopiaECola: string | null = null;
    try {
      const pixResposta = ler(
        pixCriadoSchema,
        await requisitar(ctx, `${apiBase}/v1/payments/pix`, {
          method: "POST",
          headers: { ...authHeader, "Idempotency-Key": `appmax-pix-${pedido.referencia}` },
          body: {
            order_id: pedidoCriado.id,
            document_number: cpfCnpj,
            expiration_date: `${pedido.venceNoDia} 23:59:59`,
          },
        }),
      );
      const bruto =
        pixResposta.pix_emv ??
        pixResposta.emv ??
        pixResposta.payload ??
        pixResposta.pix_qrcode_text ??
        pixResposta.qrcode_text;
      pixCopiaECola = extrairPixValido(bruto);
    } catch (e) {
      if (!(e instanceof ErroDoProvedor)) throw e;
      // O pedido já existe: não perder o `provedorRef` evita criar cobrança em dobro.
      logger.warn("pagamentos.appmax.codigo_pix_indisponivel", { status: e.status, codigo: e.codigo });
    }

    const lida = cobrancaLida(
      {
        id: pedidoCriado.id,
        status: pedidoCriado.status ?? "pendente",
        total: pedidoCriado.total ?? pedido.valorCents / 100,
        expiration_date: pedido.venceNoDia,
        metadata: { referencia: pedido.referencia },
      },
      pedido.valorCents,
      pedido.venceNoDia,
    );
    return { ...lida, provedorRef, linkUrl: null, pixCopiaECola };
  },

  async buscarPorReferencia(_ctx, _referencia) {
    // TODO(#7541): a API pública v1 da Appmax não lista pedidos por referência externa;
    // aguarda decisão do mantenedor sobre método opcional de recuperação via Idempotency-Key.
    return [];
  },

  async lerCobranca(ctx, provedorRef) {
    const { token, apiBase } = await obterToken(ctx);
    const lido = await lerPedidoCru(ctx, apiBase, token, provedorRef);
    return lido === null ? null : cobrancaLida(lido);
  },

  async lerMeiosDePagar(ctx, provedorRef): Promise<MeiosDePagar> {
    // TODO(#7541): confirmar no sandbox se `GET /v1/orders/{id}` devolve o código Pix copia e cola.
    const { token, apiBase } = await obterToken(ctx);
    const lido = await lerPedidoCru(ctx, apiBase, token, provedorRef);
    if (lido === null) return { linkUrl: null, pixCopiaECola: null };
    return { linkUrl: null, pixCopiaECola: extrairPixValido(lido.pix_emv ?? lido.emv) };
  },

  async cancelarCobranca(ctx, provedorRef) {
    // TODO(#7541): confirmar no sandbox se existe rota de cancelamento para Pix pendente.
    const { token, apiBase } = await obterToken(ctx);
    const lido = await lerPedidoCru(ctx, apiBase, token, provedorRef);
    if (lido === null) return { cancelada: true };
    const cobranca = cobrancaLida(lido);
    if (cobranca.situacao === "cancelada") return { cancelada: true };
    return { cancelada: false, lida: cobranca };
  },
};

export const adaptadorAppmax: AdaptadorDeRecebimento = {
  id: "appmax",
  nome: "Appmax",
  padraoDaChave: /"client_secret"\s*:\s*"[^"]+"/g,
  modoDaChave: modoDaChaveAppmax,
  instrumentos: Object.freeze({ pix_cobranca: pixCobranca }),

  async testarConexao(ctx) {
    const modo = modoDaChaveAppmax(ctx.chave);
    if (modo === null) return { ok: false, motivo: "chave_invalida" };
    try {
      const { cred } = await obterToken(ctx);
      return {
        ok: true,
        modo,
        conta: { id: cred.client_id, nome: null },
        prontidao: {
          conta_aprovada: "nao_lido",
          chave_pix: "nao_lido",
          limite_diario: "nao_lido",
        },
      };
    } catch (e) {
      if (!(e instanceof ErroDoProvedor)) throw e;
      if (e.status === 401 || e.codigo === "chave_real_fora_da_appmax" || e.codigo === "sem_chave") {
        return { ok: false, motivo: "chave_invalida" };
      }
      return { ok: false, motivo: e.status === 403 ? "sem_permissao" : "provedor_fora" };
    }
  },

  async prepararAviso(_ctx, { url }) {
    return { manual: { url, eventos: [...EVENTOS_DO_AVISO] } };
  },

  async lerAviso() {
    return null;
  },

  async removerAviso() {
    // Apphook é cadastrado manualmente no painel da Appmax.
  },

  verificarAviso(corpoCru, headers, segredo) {
    if (!assinaturaValida(corpoCru, headers, segredo)) return null;
    let json: unknown = null;
    try {
      json = JSON.parse(corpoCru);
    } catch {
      // Assinatura válida com corpo ilegível: devolve pista vazia para não derrubar a fila.
    }
    const lido = eventoSchema.safeParse(json);
    if (!lido.success) return { eventoId: "", tipo: "DESCONHECIDO", provedorRef: null, referencia: null };
    const { event_id: eventoId, event: tipo, data } = lido.data;
    return {
      eventoId: eventoId ?? "",
      tipo,
      provedorRef: data?.id == null ? null : String(data.id),
      referencia: data?.metadata?.referencia ?? null,
    };
  },
};
