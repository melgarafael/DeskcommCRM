/**
 * O PAGAR.ME (API v5) como gateway da EMPRESA que cobra o cliente dela.
 *
 * Escrito pela DOCUMENTAÇÃO (30/12/2026) e ainda não medido numa conta. O que não é óbvio:
 * - Cancelar uma cobrança PAGA devolve o dinheiro. `cancelarCobranca` lê antes.
 * - O pedido responde 200 mesmo quando o Pix nasce recusado (`failed`).
 * - Não há cadastro de aviso por API: é sempre à mão, no painel, com usuário e senha.
 * - A mesma base atende teste e produção; quem decide é o prefixo da chave.
 * - O e-mail é "chave forte": o mesmo e-mail em dois contatos os funde num cadastro
 *   só. Por isso ele não é enviado, e o cadastro é reencontrado pelo `code`.
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { baseDeLoopback } from "@/lib/asaas/transporte";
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
  Pagador,
  SituacaoNoGateway,
} from "./porta";

const BASE = "https://api.pagar.me/core/v5";
const TENTATIVAS = 3;
const TEMPO_LIMITE_MS = 20_000;
/** O código segue pagável depois do vencimento, como a cobrança atrasada do Asaas; quem encerra no prazo é o serviço. */
const DIAS_PAGAVEL_DEPOIS_DO_VENCIMENTO = 30;
export const USUARIO_DO_AVISO = "crm";
const EVENTOS_DO_AVISO = [
  "charge.paid",
  "charge.underpaid",
  "charge.overpaid",
  "charge.refunded",
  "charge.partial_canceled",
  "charge.payment_failed",
  "charge.chargedback",
  "order.canceled",
] as const;

const CHAVE = /^sk_(test_)?[A-Za-z0-9]{12,}$/;
function modoDaChave(chave: string): Modo | null {
  const m = CHAVE.exec(chave);
  return m === null ? null : m[1] ? "teste" : "producao";
}

const cobranca = z.object({
  id: z.string().min(1),
  status: z.string(),
  amount: z.number().int(),
  paid_amount: z.number().int().nullish(),
  canceled_amount: z.number().int().nullish(),
  paid_at: z.string().nullish(),
  last_transaction: z.object({ qr_code: z.string().nullish(), qr_code_url: z.string().nullish() }).nullish(),
});
const pedidoLido = z.object({
  id: z.string().min(1),
  code: z.string().nullish(),
  created_at: z.string().nullish(),
  charges: z.array(cobranca).min(1),
  metadata: z.object({ vence_em: z.string().nullish() }).nullish(),
});
type PedidoDoPagarme = z.infer<typeof pedidoLido>;
type CobrancaDoPagarme = z.infer<typeof cobranca>;
const listaDe = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const cliente = z.object({ id: z.string().min(1), code: z.string().nullish(), document: z.string().nullish() });
const evento = z.object({
  id: z.string().min(1).max(200),
  type: z.string().regex(/^[a-z_.]{1,64}$/),
  data: z.object({
    id: z.string().max(100).nullish(),
    code: z.string().max(200).nullish(),
    order: z.object({ id: z.string().max(100).nullish(), code: z.string().max(200).nullish() }).nullish(),
  }),
});

const id = encodeURIComponent;

function ler<T>(schema: z.ZodType<T>, dados: unknown): T {
  const lido = schema.safeParse(dados);
  if (!lido.success) throw new ErroDoProvedor(200, "resposta_invalida", false);
  return lido.data;
}

function erroDoStatus(status: number): ErroDoProvedor {
  if (status === 401) return new ErroDoProvedor(401, "chave_invalida", false, true);
  if (status === 403) return new ErroDoProvedor(403, "sem_permissao", false, true);
  if (status === 429) return new ErroDoProvedor(429, "rate_limit", true);
  if (status >= 500) return new ErroDoProvedor(status, "provedor_fora", true);
  return new ErroDoProvedor(status, status === 404 ? "nao_encontrado" : "recusado", false);
}

async function chamar(ctx: ContextoDoRecebimento, metodo: "GET" | "POST" | "DELETE", caminho: string, corpo?: Record<string, unknown>): Promise<unknown> {
  const modo = modoDaChave(ctx.chave);
  if (modo === null) throw new ErroDoProvedor(null, "sem_chave", false, true);
  if (ctx.baseUrl !== undefined && (modo === "producao" || !baseDeLoopback(ctx.baseUrl))) {
    throw new ErroDoProvedor(null, "chave_real_fora_do_gateway", false, true);
  }
  const base = ctx.baseUrl?.replace(/\/+$/, "") ?? BASE;
  const esperar = ctx.esperar ?? ((ms: number) => new Promise<void>((pronto) => setTimeout(pronto, ms)));
  for (let tentativa = 1; ; tentativa += 1) {
    let erro: ErroDoProvedor;
    try {
      const r = await (ctx.fetch ?? fetch)(`${base}${caminho}`, {
        method: metodo,
        headers: {
          authorization: `Basic ${Buffer.from(`${ctx.chave}:`).toString("base64")}`,
          "user-agent": `recebimento-na-conversa/${ctx.marca}`,
          accept: "application/json",
          ...(corpo ? { "content-type": "application/json" } : {}),
        },
        body: corpo && JSON.stringify(corpo),
        cache: "no-store",
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
      if (r.ok) {
        return await r.json().catch(() => {
          throw new ErroDoProvedor(r.status, "resposta_invalida", false);
        });
      }
      erro = erroDoStatus(r.status);
    } catch (e) {
      if (e instanceof ErroDoProvedor) throw e;
      erro = new ErroDoProvedor(null, "sem_resposta", true);
    }
    // Criar e cancelar movem dinheiro: sem resposta, quem decide é a releitura. 429 é recusa antes de processar.
    const repetivel = metodo === "GET" ? erro.transitorio : erro.status === 429;
    if (tentativa >= TENTATIVAS || !repetivel) throw erro;
    logger.warn("pagamentos.pagarme.nova_tentativa", { status: erro.status, codigo: erro.codigo, tentativa });
    await esperar(500 * 2 ** (tentativa - 1));
  }
}

/** O que entrou, em centavos. `null` = houve pagamento e o gateway não disse quanto. */
function pago(c: CobrancaDoPagarme): number | null {
  if (c.paid_amount != null) return c.paid_amount;
  if (c.status === "paid") return c.amount;
  return c.paid_at || c.status === "overpaid" || c.status === "underpaid" ? null : 0;
}

function situacaoDe(c: CobrancaDoPagarme): SituacaoNoGateway {
  const entrou = pago(c);
  if (entrou === null) return "desconhecida";
  switch (c.status) {
    case "pending":
    case "processing":
      return "pendente";
    case "paid":
    case "overpaid":
    case "underpaid":
      return "paga";
    // O estorno também se chama `canceled`: o que separa os dois é ter havido pagamento.
    case "canceled":
      return entrou > 0 ? "estornada" : "cancelada";
    case "failed":
      return entrou > 0 ? "desconhecida" : "cancelada";
    case "chargedback":
      return "contestada";
    default:
      return "desconhecida";
  }
}

function lida(p: PedidoDoPagarme): CobrancaLida {
  // Um pedido nosso tem uma cobrança só.
  const c = p.charges[0]!;
  const situacao = situacaoDe(c);
  if (situacao === "desconhecida") logger.warn("pagamentos.pagarme.situacao_desconhecida", { situacao: c.status.slice(0, 40) });
  const pagoCents = pago(c) ?? 0;
  return {
    provedorRef: p.id,
    referencia: p.code ?? null,
    situacao,
    cobradoCents: c.amount,
    pagoCents,
    estornadoCents: pagoCents === 0 ? 0 : situacao === "estornada" ? (c.canceled_amount ?? pagoCents) : (c.canceled_amount ?? 0),
    pagamentos: pagoCents > 0 ? [c.id] : [],
    pagoNoDia: pagoCents > 0 ? (c.paid_at?.slice(0, 10) ?? null) : null,
    venceNoDia: p.metadata?.vence_em ?? "",
  };
}

function meios(p: PedidoDoPagarme): MeiosDePagar {
  const t = p.charges[0]!.last_transaction;
  const codigo = t?.qr_code?.trim() ?? "";
  if (ehCodigoPix(codigo)) return { linkUrl: null, pixCopiaECola: codigo };
  logger.warn("pagamentos.pagarme.codigo_pix_recusado", { motivo: codigo ? "nao_confere" : "ausente" });
  // A imagem do QR é o que resta para pagar. Vira link na conversa: só https.
  const url = t?.qr_code_url;
  return { linkUrl: url && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null, pixCopiaECola: null };
}

async function lerPedido(ctx: ContextoDoRecebimento, provedorRef: string): Promise<PedidoDoPagarme | null> {
  try {
    return ler(pedidoLido, await chamar(ctx, "GET", `/orders/${id(provedorRef)}`));
  } catch (e) {
    if (e instanceof ErroDoProvedor && e.status === 404) return null;
    throw e;
  }
}

/** O cadastro que o CRM criou para este contato, se já tem documento. */
async function acharCliente(ctx: ContextoDoRecebimento, contatoRef: string): Promise<string | null> {
  const { data } = ler(listaDe(cliente), await chamar(ctx, "GET", `/customers?code=${id(contatoRef)}&size=30`));
  return data.find((c) => c.code === contatoRef && c.document)?.id ?? null;
}

/** Celular brasileiro em E.164 → o formato deles. Outro país: fica sem, e o gateway decide. */
function telefones(e164: string | null | undefined) {
  const m = /^\+55(\d{2})(\d{8,9})$/.exec(e164 ?? "");
  return m ? { phones: { mobile_phone: { country_code: "55", area_code: m[1], number: m[2] } } } : {};
}

function dadosDoCliente(pagador: Pagador) {
  if (pagador.documento === null) throw new ErroDoProvedor(null, "documento_obrigatorio", false);
  const document = documentoDoPagador(pagador.documento);
  if (document === null) throw new ErroDoProvedor(null, "documento_invalido", false);
  const empresa = document.length === 14;
  return {
    name: pagador.nome.slice(0, 64),
    code: pagador.contatoRef,
    document,
    document_type: empresa ? "CNPJ" : "CPF",
    type: empresa ? "company" : "individual",
    ...telefones(pagador.telefone),
  };
}

function expiraEm(venceNoDia: string): string {
  const fim = Date.parse(`${venceNoDia}T23:59:59Z`) + DIAS_PAGAVEL_DEPOIS_DO_VENCIMENTO * 86_400_000;
  return new Date(fim).toISOString().slice(0, 19);
}

const pixCobranca: Instrumento = {
  id: "pix_cobranca",
  formas: ["pix"],
  dadosDoPagador: ["documento"],
  devolveLink: false,
  devolveCopiaECola: true,
  validade: "dia",
  usoUnico: true,
  cancelavel: true,
  conciliavel: true,
  // A documentação só exige maior que zero.
  minimoCents: 1,

  async faltaDoPagador(ctx, pagador) {
    if (pagador.documento !== null) return documentoDoPagador(pagador.documento) === null ? "documento_invalido" : null;
    return (await acharCliente(ctx, pagador.contatoRef)) ? null : "documento";
  },

  async criarCobranca(ctx, pedido) {
    const existente = await acharCliente(ctx, pedido.pagador.contatoRef);
    const criado = ler(
      pedidoLido,
      await chamar(ctx, "POST", "/orders", {
        code: pedido.referencia,
        items: [{ amount: pedido.valorCents, description: pedido.descricao, quantity: 1, code: pedido.referencia }],
        ...(existente ? { customer_id: existente } : { customer: dadosDoCliente(pedido.pagador) }),
        payments: [{ payment_method: "pix", pix: { expires_at: expiraEm(pedido.venceNoDia) } }],
        metadata: { vence_em: pedido.venceNoDia },
      }),
    );
    // Recusado com 200: ninguém consegue pagar, então não houve cobrança.
    if (criado.charges[0]!.status === "failed") throw new ErroDoProvedor(422, "pix_recusado", false);
    return { ...lida(criado), ...meios(criado) };
  },

  async buscarPorReferencia(ctx, referencia) {
    const { data } = ler(listaDe(z.object({ id: z.string().min(1), code: z.string().nullish(), created_at: z.string().nullish() })), await chamar(ctx, "GET", `/orders?code=${id(referencia)}&size=30`));
    const nossos = data
      .filter((p) => p.code === referencia)
      .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id));
    // A lista pode vir resumida: a situação sai sempre da leitura pelo id.
    const lidos = await Promise.all(nossos.map((p) => lerPedido(ctx, p.id)));
    return lidos.filter((p) => p !== null).map(lida);
  },

  async lerCobranca(ctx, provedorRef) {
    const p = await lerPedido(ctx, provedorRef);
    return p && lida(p);
  },

  async lerMeiosDePagar(ctx, provedorRef) {
    const p = await lerPedido(ctx, provedorRef);
    return p && lida(p).situacao === "pendente" ? meios(p) : { linkUrl: null, pixCopiaECola: null };
  },

  async cancelarCobranca(ctx, provedorRef) {
    const antes = await lerPedido(ctx, provedorRef);
    if (antes === null || lida(antes).situacao === "cancelada") return { cancelada: true };
    // Aqui o cancelamento de uma cobrança paga é um ESTORNO: só se cancela o que está pendente.
    if (lida(antes).situacao !== "pendente") return { cancelada: false, lida: lida(antes) };
    try {
      await chamar(ctx, "DELETE", `/charges/${id(antes.charges[0]!.id)}`);
    } catch (e) {
      if (!(e instanceof ErroDoProvedor) || e.transitorio || e.credencialInvalida) throw e;
    }
    // Pago entre a leitura e o cancelamento: o gateway devolveu, e a equipe precisa saber.
    const depois = await lerPedido(ctx, provedorRef);
    if (depois === null || lida(depois).situacao === "cancelada") return { cancelada: true };
    return { cancelada: false, lida: lida(depois) };
  },
};

const resumo = (v: string) => createHash("sha256").update(v, "utf8").digest();

export const adaptadorPagarme: AdaptadorDeRecebimento = {
  id: "pagarme",
  nome: "Pagar.me",
  padraoDaChave: /\bsk_(?:test_)?[A-Za-z0-9]{12,}/g,
  modoDaChave,
  instrumentos: Object.freeze({ pix_cobranca: pixCobranca }),

  async testarConexao(ctx) {
    const modo = modoDaChave(ctx.chave);
    if (modo === null) return { ok: false, motivo: "chave_invalida" };
    try {
      await chamar(ctx, "GET", "/orders?size=1");
      return {
        ok: true,
        modo,
        // ponytail: a API não diz de que conta é a chave, então a identidade é a própria chave. Trocar
        // a chave da mesma conta pede confirmação, e o que foi cobrado segue na chave antiga.
        conta: { id: `chave_${resumo(ctx.chave).toString("hex").slice(0, 24)}`, nome: `Pagar.me ${ctx.chave.slice(-4)}` },
        prontidao: { conta_aprovada: "nao_lido", chave_pix: "nao_lido", limite_diario: "nao_lido" },
      };
    } catch (e) {
      if (!(e instanceof ErroDoProvedor)) throw e;
      if (e.status === 401 || e.status === null && !e.transitorio) return { ok: false, motivo: "chave_invalida" };
      return { ok: false, motivo: e.status === 403 ? "sem_permissao" : "provedor_fora" };
    }
  },

  prepararAviso: async (_ctx, { url }) => ({ manual: { url, eventos: [...EVENTOS_DO_AVISO], usuario: USUARIO_DO_AVISO } }),
  // Cadastrado à mão, sem id: quem prova que está de pé é o último aviso recebido.
  lerAviso: async () => null,
  removerAviso: async () => {},

  verificarAviso(corpoCru, headers, segredo) {
    const recebido = headers.get("authorization");
    const esperado = `Basic ${Buffer.from(`${USUARIO_DO_AVISO}:${segredo}`).toString("base64")}`;
    if (!recebido || !segredo || !timingSafeEqual(resumo(recebido), resumo(esperado))) return null;
    let json: unknown = null;
    try {
      json = JSON.parse(corpoCru);
    } catch {
      // Senha certa e corpo ilegível: vira pista vazia.
    }
    const lido = evento.safeParse(json);
    if (!lido.success) return { eventoId: "", tipo: "DESCONHECIDO", provedorRef: null, referencia: null };
    const { id: eventoId, type: tipo, data } = lido.data;
    // `charge.*` traz o pedido dentro; `order.*` é o próprio pedido.
    const pedido = tipo.startsWith("order.") ? data : data.order;
    return { eventoId, tipo, provedorRef: pedido?.id ?? null, referencia: pedido?.code ?? data.code ?? null };
  },
};
