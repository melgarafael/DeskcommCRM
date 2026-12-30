/**
 * O ASAAS como gateway da EMPRESA que cobra o cliente dela (desenho de
 * pagamentos na conversa, §9). Outro eixo da cobrança do revendedor: divide com
 * ela só o transporte (`lib/asaas/transporte.ts`).
 *
 * O que não é óbvio, medido na conta de teste em 17/12/2026 (§15):
 * - Cobrança apagada continua `status: PENDING`, com `deleted: true`. Por isso
 *   `deleted` é lido ANTES da situação, sempre na leitura completa pelo id.
 * - A mesma referência cria duas cobranças. A proteção contra criar em dobro é
 *   de quem chama: reserva, e consulta pela referência quando o erro é inconclusivo.
 * - Cliente sem documento é aceito no cadastro e recusado só na cobrança.
 * - O id do evento é `evt_<igual por tipo>&<número>`: guarda-se inteiro.
 */
import { z } from "zod";

import { avisoDoAsaasAutentico, criarTransporteAsaas, ler, modoDaChaveAsaas, type ChamarAsaas } from "@/lib/asaas/transporte";
import { documentoDoPagador } from "@/lib/cobranca/documento";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";
import { ehCodigoPix } from "@/lib/messaging/codigo-pix";

import type {
  AdaptadorDeRecebimento,
  CobrancaLida,
  ContextoDoRecebimento,
  Instrumento,
  ItemDeProntidao,
  MeiosDePagar,
  Pagador,
  SituacaoNoGateway,
} from "./porta";

/** Tudo que pode mudar o dinheiro de uma cobrança. Nenhum carrega estado: é só "releia". */
const EVENTOS_DO_AVISO = [
  "PAYMENT_UPDATED",
  "PAYMENT_CONFIRMED",
  "PAYMENT_RECEIVED",
  "PAYMENT_OVERDUE",
  "PAYMENT_DELETED",
  "PAYMENT_RESTORED",
  "PAYMENT_REFUNDED",
  "PAYMENT_PARTIALLY_REFUNDED",
  "PAYMENT_REFUND_IN_PROGRESS",
  "PAYMENT_REFUND_DENIED",
  "PAYMENT_RECEIVED_IN_CASH_UNDONE",
  "PAYMENT_CHARGEBACK_REQUESTED",
  "PAYMENT_CHARGEBACK_DISPUTE",
  "PAYMENT_AWAITING_CHARGEBACK_REVERSAL",
] as const;

const SITUACAO: Readonly<Record<string, SituacaoNoGateway>> = {
  PENDING: "pendente",
  OVERDUE: "atrasada",
  RECEIVED: "paga",
  CONFIRMED: "paga",
  RECEIVED_IN_CASH: "paga",
  REFUND_REQUESTED: "em_estorno",
  REFUND_IN_PROGRESS: "em_estorno",
  REFUNDED: "estornada",
  CHARGEBACK_REQUESTED: "contestada",
  CHARGEBACK_DISPUTE: "contestada",
  AWAITING_CHARGEBACK_REVERSAL: "contestada",
};
/** Situações em que o dinheiro entrou, mesmo que depois tenha voltado. */
const HOUVE_DINHEIRO = new Set<SituacaoNoGateway>(["paga", "em_estorno", "estornada", "contestada"]);

const comId = z.object({ id: z.string().min(1) });
const lista = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const cliente = comId.extend({
  deleted: z.boolean().nullish(),
  cpfCnpj: z.string().nullish(),
  externalReference: z.string().nullish(),
});
const cobranca = comId.extend({
  status: z.string(),
  deleted: z.boolean().nullish(),
  value: z.number(),
  /** Preenchido quando o valor pago difere do cobrado (documentação; não medido). */
  originalValue: z.number().nullish(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateCreated: z.string().nullish(),
  clientPaymentDate: z.string().nullish(),
  paymentDate: z.string().nullish(),
  externalReference: z.string().nullish(),
  invoiceUrl: z.string().nullish(),
  refunds: z.array(z.object({ status: z.string().nullish(), value: z.number() })).nullish(),
});
type CobrancaDoAsaas = z.infer<typeof cobranca>;
const pix = z.object({ payload: z.string(), expirationDate: z.string().nullish() });
const aviso = z.object({
  enabled: z.boolean(),
  interrupted: z.boolean().nullish(),
});
const evento = z.object({
  id: z.string().min(1).max(200),
  event: z.string().regex(/^[A-Z_]{1,64}$/),
  payment: z
    .object({ id: z.string().max(100).nullish(), externalReference: z.string().max(200).nullish() })
    .nullish(),
});

const centavos = (reais: number) => Math.round(reais * 100);
const id = encodeURIComponent;

function transporte(ctx: ContextoDoRecebimento): ChamarAsaas {
  return criarTransporteAsaas({
    lerChave: async () => ctx.chave,
    userAgent: `recebimento-na-conversa/${ctx.marca}`,
    prefixoDoLog: "pagamentos.asaas",
    fetch: ctx.fetch,
    baseUrl: ctx.baseUrl,
    esperar: ctx.esperar,
  });
}

function cobrancaLida(c: CobrancaDoAsaas): CobrancaLida {
  const situacao = c.deleted === true ? "cancelada" : (SITUACAO[c.status] ?? "desconhecida");
  if (situacao === "desconhecida") logger.warn("pagamentos.asaas.situacao_desconhecida", { situacao: c.status.slice(0, 40) });
  const entrou = HOUVE_DINHEIRO.has(situacao);
  const devolvido = (c.refunds ?? []).filter((r) => r.status === "DONE").reduce((soma, r) => soma + centavos(r.value), 0);
  return {
    provedorRef: c.id,
    referencia: c.externalReference ?? null,
    situacao,
    cobradoCents: centavos(c.originalValue ?? c.value),
    pagoCents: entrou ? centavos(c.value) : 0,
    estornadoCents: situacao === "estornada" ? centavos(c.value) : devolvido,
    pagamentos: entrou ? [c.id] : [],
    pagoNoDia: entrou ? (c.clientPaymentDate ?? c.paymentDate ?? null) : null,
    venceNoDia: c.dueDate,
  };
}

/** Vira link na conversa do cliente: só https (http só contra o dublê em loopback). */
function linkSeguro(ctx: ContextoDoRecebimento, url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  if (protocol === "https:" || (protocol === "http:" && ctx.baseUrl !== undefined)) return url;
  logger.warn("pagamentos.asaas.link_recusado", { esquema: protocol });
  return null;
}

/**
 * O copia e cola, ou `null`. Nunca lança: a cobrança JÁ existe, e perder o id
 * dela por causa do código criaria outra. O link da fatura mostra o mesmo Pix, e
 * `lerMeiosDePagar` tenta de novo.
 */
async function lerPix(chamar: ChamarAsaas, c: CobrancaDoAsaas): Promise<string | null> {
  try {
    const lido = ler(pix, await chamar("GET", `/payments/${id(c.id)}/pixQrCode`));
    const codigo = lido.payload.trim();
    // Conta sem chave Pix: o código morre hoje, antes do vencimento. Só o link serve.
    const morreAntes = lido.expirationDate != null && lido.expirationDate.slice(0, 10) < c.dueDate;
    if (ehCodigoPix(codigo) && !morreAntes) return codigo;
    logger.warn("pagamentos.asaas.codigo_pix_recusado", { motivo: morreAntes ? "vence_antes_da_cobranca" : "nao_confere" });
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    logger.warn("pagamentos.asaas.codigo_pix_indisponivel", { status: e.status, codigo: e.codigo });
  }
  return null;
}

async function meios(ctx: ContextoDoRecebimento, chamar: ChamarAsaas, c: CobrancaDoAsaas): Promise<MeiosDePagar> {
  return { linkUrl: linkSeguro(ctx, c.invoiceUrl), pixCopiaECola: await lerPix(chamar, c) };
}

/**
 * Só o cadastro que o CRM criou para este contato. O que a empresa cadastrou por
 * fora não é reaproveitado: mexer nele mudaria as outras integrações dela.
 */
async function acharCliente(chamar: ChamarAsaas, contatoRef: string) {
  const { data } = ler(lista(cliente), await chamar("GET", `/customers?externalReference=${id(contatoRef)}&limit=100`));
  const nossos = data.filter((c) => c.deleted !== true && c.externalReference === contatoRef);
  // Com documento primeiro: dois cadastros são possíveis se uma resposta se perdeu.
  return nossos.find((c) => c.cpfCnpj) ?? nossos[0] ?? null;
}

async function garantirCliente(chamar: ChamarAsaas, pagador: Pagador): Promise<string> {
  const existente = await acharCliente(chamar, pagador.contatoRef);
  if (existente?.cpfCnpj) return existente.id;
  if (pagador.documento === null) throw new ErroDoProvedor(null, "documento_obrigatorio", false);
  const cpfCnpj = documentoDoPagador(pagador.documento);
  if (cpfCnpj === null) throw new ErroDoProvedor(null, "documento_invalido", false);
  if (existente) {
    await chamar("PUT", `/customers/${id(existente.id)}`, { cpfCnpj });
    return existente.id;
  }
  const criado = await chamar("POST", "/customers", {
    name: pagador.nome,
    cpfCnpj,
    externalReference: pagador.contatoRef,
    // Quem fala com o cliente é o CRM: as mensagens do Asaas sairiam em dobro, e a empresa paga por elas.
    notificationDisabled: true,
  });
  return ler(comId, criado).id;
}

async function lerCrua(chamar: ChamarAsaas, provedorRef: string): Promise<CobrancaDoAsaas | null> {
  try {
    return ler(cobranca, await chamar("GET", `/payments/${id(provedorRef)}`));
  } catch (e) {
    if (e instanceof ErroDoProvedor && e.status === 404) return null;
    throw e;
  }
}

const pixCobranca: Instrumento = {
  id: "pix_cobranca",
  formas: ["pix"],
  dadosDoPagador: ["documento"],
  devolveLink: true,
  devolveCopiaECola: true,
  validade: "dia",
  usoUnico: true,
  cancelavel: true,
  conciliavel: true,
  // Documentação do Asaas; a recusa do gateway continua valendo se ele mudar.
  minimoCents: 500,

  async faltaDoPagador(ctx, pagador) {
    if (pagador.documento !== null) return documentoDoPagador(pagador.documento) === null ? "documento_invalido" : null;
    return (await acharCliente(transporte(ctx), pagador.contatoRef))?.cpfCnpj ? null : "documento";
  },

  async criarCobranca(ctx, pedido) {
    const chamar = transporte(ctx);
    const customer = await garantirCliente(chamar, pedido.pagador);
    const criada = ler(
      cobranca,
      await chamar("POST", "/payments", {
        customer,
        billingType: "PIX",
        value: pedido.valorCents / 100,
        dueDate: pedido.venceNoDia,
        description: pedido.descricao,
        externalReference: pedido.referencia,
      }),
    );
    return { ...cobrancaLida(criada), ...(await meios(ctx, chamar, criada)) };
  },

  async buscarPorReferencia(ctx, referencia) {
    const { data } = ler(lista(cobranca), await transporte(ctx)("GET", `/payments?externalReference=${id(referencia)}&limit=100`));
    return data
      .filter((c) => c.externalReference === referencia)
      // `dateCreated` não tem hora: no empate, o id só garante a MESMA escolha em toda rodada.
      .sort((a, b) => (a.dateCreated ?? "").localeCompare(b.dateCreated ?? "") || a.id.localeCompare(b.id))
      .map(cobrancaLida);
  },

  async lerCobranca(ctx, provedorRef) {
    const lida = await lerCrua(transporte(ctx), provedorRef);
    return lida === null ? null : cobrancaLida(lida);
  },

  async lerMeiosDePagar(ctx, provedorRef) {
    const chamar = transporte(ctx);
    const lida = await lerCrua(chamar, provedorRef);
    if (lida === null || lida.deleted === true) return { linkUrl: null, pixCopiaECola: null };
    return meios(ctx, chamar, lida);
  },

  async cancelarCobranca(ctx, provedorRef) {
    const chamar = transporte(ctx);
    try {
      await chamar("DELETE", `/payments/${id(provedorRef)}`);
      return { cancelada: true };
    } catch (e) {
      // 400 = "só pendentes ou vencidas"; 404 = já não existe. O resto (rede, chave) sobe.
      if (!(e instanceof ErroDoProvedor) || (e.status !== 400 && e.status !== 404)) throw e;
      const lida = await lerCrua(chamar, provedorRef);
      if (lida === null || lida.deleted === true) return { cancelada: true };
      return { cancelada: false, lida: cobrancaLida(lida) };
    }
  },
};

/** Um item que não deu para ler é `nao_lido`, e não derruba a conexão. */
async function item(leitura: () => Promise<boolean>): Promise<ItemDeProntidao> {
  try {
    return (await leitura()) ? "ok" : "falta";
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    return "nao_lido";
  }
}

async function lerNome(chamar: ChamarAsaas): Promise<string | null> {
  try {
    const lido = ler(
      z.object({ companyName: z.string().nullish(), name: z.string().nullish() }),
      await chamar("GET", "/myAccount/commercialInfo/"),
    );
    return lido.companyName?.trim() || lido.name?.trim() || null;
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    return null;
  }
}

export const adaptadorAsaas: AdaptadorDeRecebimento = {
  id: "asaas",
  nome: "Asaas",
  padraoDaChave: /\$aact_[A-Za-z0-9_]+\S*/g,
  modoDaChave: modoDaChaveAsaas,
  instrumentos: Object.freeze({ pix_cobranca: pixCobranca }),

  async testarConexao(ctx) {
    const modo = modoDaChaveAsaas(ctx.chave);
    if (modo === null) return { ok: false, motivo: "chave_invalida" };
    const chamar = transporte(ctx);
    try {
      const conta = ler(comId.extend({ general: z.string().nullish() }), await chamar("GET", "/myAccount/status/"));
      const [nome, chavePix, limite] = await Promise.all([
        lerNome(chamar),
        item(async () => ler(lista(z.unknown()), await chamar("GET", "/pix/addressKeys?status=ACTIVE&limit=1")).data.length > 0),
        item(async () => {
          const forma = z.object({ creation: z.object({ daily: z.object({ wasReached: z.boolean() }) }) });
          return !ler(forma, await chamar("GET", "/payments/limits")).creation.daily.wasReached;
        }),
      ]);
      return {
        ok: true,
        modo,
        conta: { id: conta.id, nome },
        prontidao: {
          conta_aprovada: conta.general == null ? "nao_lido" : conta.general === "APPROVED" ? "ok" : "falta",
          chave_pix: chavePix,
          limite_diario: limite,
        },
      };
    } catch (e) {
      if (!(e instanceof ErroDoProvedor)) throw e;
      if (e.status === 401 || e.codigo === "chave_real_fora_do_asaas") return { ok: false, motivo: "chave_invalida" };
      return { ok: false, motivo: e.status === 403 ? "sem_permissao" : "provedor_fora" };
    }
  },

  async prepararAviso(ctx, { url, segredo, email }) {
    try {
      const criado = await transporte(ctx)("POST", "/webhooks", {
        name: `Recebimento na conversa ${ctx.marca}`,
        url,
        email,
        enabled: true,
        interrupted: false,
        apiVersion: 3,
        // O CRM relê a cobrança: ordem não importa, e o sequencial atrasa atrás da própria fila.
        sendType: "NON_SEQUENTIALLY",
        authToken: segredo,
        events: [...EVENTOS_DO_AVISO],
      });
      // A resposta ecoa o segredo; `comId` descarta o resto.
      return { avisoId: ler(comId, criado).id };
    } catch (e) {
      const recusou = e instanceof ErroDoProvedor && !e.transitorio && e.status !== null && e.status >= 400 && e.status !== 401;
      if (!recusou) throw e;
      logger.warn("pagamentos.asaas.aviso_manual", { status: e.status, codigo: e.codigo });
      return { manual: { url, eventos: [...EVENTOS_DO_AVISO] } };
    }
  },

  async lerAviso(ctx, avisoId) {
    try {
      const lido = ler(aviso, await transporte(ctx)("GET", `/webhooks/${id(avisoId)}`));
      return { ligado: lido.enabled, filaInterrompida: lido.interrupted === true };
    } catch (e) {
      if (e instanceof ErroDoProvedor && e.status === 404) return null;
      throw e;
    }
  },

  async removerAviso(ctx, avisoId) {
    try {
      await transporte(ctx)("DELETE", `/webhooks/${id(avisoId)}`);
    } catch (e) {
      if (!(e instanceof ErroDoProvedor && e.status === 404)) throw e;
    }
  },

  verificarAviso(corpoCru, headers, segredo) {
    if (!avisoDoAsaasAutentico(headers, segredo)) return null;
    let json: unknown = null;
    try {
      json = JSON.parse(corpoCru);
    } catch {
      // Segredo certo e corpo ilegível: recusar faria o Asaas parar a fila. Vira pista vazia.
    }
    const lido = evento.safeParse(json);
    if (!lido.success) return { eventoId: "", tipo: "DESCONHECIDO", provedorRef: null, referencia: null };
    const { id: eventoId, event: tipo, payment } = lido.data;
    return { eventoId, tipo, provedorRef: payment?.id ?? null, referencia: payment?.externalReference ?? null };
  },
};
