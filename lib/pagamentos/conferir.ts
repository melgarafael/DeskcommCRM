/**
 * CONFERIR: ler a cobrança no gateway, com a credencial da conta que a criou, e
 * aplicar o que a leitura diz. É o único caminho até "pago" fora do modo manual:
 * o aviso do gateway e o relógio só acordam esta função.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";

import type { CobrancaLida, Instrumento } from "./adaptadores/porta";
import { avisoDeDevolucao, avisoSemMudanca } from "./aviso-a-equipe";
import { avisarClienteDoPagamento } from "./aviso-ao-cliente";
import { avisarSobreCobranca } from "./avisos";
import { TABELA_DE_COBRANCAS, FalhaDaCobranca, lerCobranca, mudarSe, type Cobranca } from "./cobranca";
import { moverParaGanho } from "./confirmar";
import { abrirConta, contaPorId, type ContaAberta } from "./conta";
import { PREFIXO_DA_BAIXA, decidirDesfecho } from "./desfecho";
import { auditarCobranca, emitirEvento, registrarNaLinhaDoTempo, tocarMensagens } from "./efeitos";
import { desfazerVendaDaCobranca, registrarVendaDaCobranca } from "./venda";

const ATOR = { type: "webhook_source", id: "pagamentos" } as const;

export type ResultadoDaConferencia =
  /** `emAberto` = o gateway respondeu que dá para pagar. Não reconhecida, contestada ou em devolução: falso. */
  | { ok: true; mudou: boolean; cobranca: Cobranca; emAberto: boolean }
  /** A leitura não aconteceu. `transitorio` = vale tentar de novo; `soEsta` = o problema é desta cobrança, não da conta. */
  | { ok: false; transitorio: boolean; soEsta?: boolean };

export function instrumentoDaCobranca(aberta: ContaAberta, c: Cobranca): Instrumento | null {
  const id = c.instrumento ?? "";
  return Object.hasOwn(aberta.adaptador.instrumentos, id) ? (aberta.adaptador.instrumentos[id] ?? null) : null;
}

export async function contaDaCobranca(admin: SupabaseClient, c: Cobranca): Promise<ContaAberta | null> {
  if (c.gateway_id === null) return null;
  const linha = await contaPorId(admin, c.organization_id, c.gateway_id);
  return linha ? abrirConta(linha) : null;
}

/** Só carimba a hora. Não muda situação, então não precisa de compare-and-set. */
async function carimbarConferencia(admin: SupabaseClient, c: Cobranca): Promise<void> {
  const { error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .update({ conferida_em: new Date().toISOString() })
    .eq("organization_id", c.organization_id)
    .eq("id", c.id);
  if (error) throw new FalhaDaCobranca("conferência não carimbada", error.code);
}

export async function aplicarLeitura(admin: SupabaseClient, antes: Cobranca, lida: CobrancaLida, requestId: string): Promise<{ mudou: boolean; cobranca: Cobranca }> {
  const desfecho = decidirDesfecho(antes, lida);
  if (desfecho.tipo === "devolveu_parte") {
    const depois = await mudarSe(admin, antes, { valor_devolvido_cents: desfecho.devolvidoCents, conferida_em: new Date().toISOString() });
    if (depois) await contarDevolucao(admin, depois, requestId);
    return { mudou: depois !== null, cobranca: depois ?? antes };
  }
  if (desfecho.tipo !== "muda") {
    await carimbarConferencia(admin, antes);
    if (desfecho.tipo === "avisa") await avisarSobreCobranca(admin, antes.organization_id, antes.id, avisoSemMudanca(desfecho.aviso, antes));
    return { mudou: false, cobranca: antes };
  }

  const agora = new Date().toISOString();
  const entrou = desfecho.status !== "cancelada";
  const pagamento = lida.pagamentos[0] ?? lida.provedorRef;
  const depois = await mudarSe(admin, antes, {
    status: desfecho.status,
    conferir_motivo: desfecho.motivo,
    conferida_em: agora,
    ...(entrou
      ? {
          pago_em: antes.pago_em ?? agora,
          valor_pago_cents: lida.pagoCents,
          external_id: antes.external_id && !antes.external_id.startsWith(PREFIXO_DA_BAIXA) ? antes.external_id : pagamento,
          prova: "conferido_no_gateway",
          ...(desfecho.status === "estornada" ? { valor_devolvido_cents: lida.estornadoCents } : {}),
        }
      : { cancelada_em: agora }),
  });
  if (depois === null) {
    // Outra leitura do mesmo pagamento venceu: os efeitos são dela.
    return { mudou: false, cobranca: (await lerCobranca(admin, antes.organization_id, antes.id)) ?? antes };
  }

  if (desfecho.status === "estornada") {
    await contarDevolucao(admin, depois, requestId);
    return { mudou: true, cobranca: depois };
  }
  if (desfecho.efeitos) await registrarVendaDaCobranca(admin, depois, requestId);
  const movido = desfecho.efeitos && depois.ao_pagar === "ganhar_negocio" ? await moverParaGanho(admin, depois) : undefined;
  const sistema = { userId: null, requestId };
  if (desfecho.status === "cancelada") {
    await registrarNaLinhaDoTempo(admin, depois, "charge_canceled", ATOR);
    await auditarCobranca("pagamento.cobranca_cancelada", depois, sistema, { onde: "gateway" });
    await emitirEvento(admin, "pagamento.cancelado", depois);
  } else if (desfecho.status === "paga" && desfecho.motivo !== "em_dobro") {
    await registrarNaLinhaDoTempo(admin, depois, "payment_confirmed", ATOR, movido);
    await auditarCobranca("pagamento.confirmado", depois, sistema, { negocio: movido?.moveu ? "movido" : (movido?.motivo ?? "nao_se_aplica") });
    await emitirEvento(admin, "pagamento.pago", depois);
    await avisarClienteDoPagamento(admin, depois);
  } else {
    await registrarNaLinhaDoTempo(admin, depois, "charge_to_check", ATOR);
    await auditarCobranca("pagamento.a_conferir", depois, sistema);
    await emitirEvento(admin, "pagamento.a_conferir", depois);
  }
  await tocarMensagens(admin, depois);
  // Pago e já devolvido em parte na mesma leitura: a segunda volta só vê a devolução.
  if (lida.estornadoCents > 0) return { mudou: true, cobranca: (await aplicarLeitura(admin, depois, lida, requestId)).cobranca };
  return { mudou: true, cobranca: depois };
}

/** Não reabre o negócio: quem sabe se a venda acabou é a equipe. */
async function contarDevolucao(admin: SupabaseClient, c: Cobranca, requestId: string): Promise<void> {
  await registrarNaLinhaDoTempo(admin, c, "charge_refunded", ATOR);
  await auditarCobranca("pagamento.devolvido", c, { userId: null, requestId });
  if (c.status === "estornada") {
    await desfazerVendaDaCobranca(admin, c, requestId);
    await emitirEvento(admin, "pagamento.estornado", c);
  }
  await avisarSobreCobranca(admin, c.organization_id, c.id, avisoDeDevolucao(c));
  await tocarMensagens(admin, c);
}

export async function conferirCobranca(
  admin: SupabaseClient,
  cobranca: Cobranca,
  aberta: ContaAberta | null,
  requestId: string,
): Promise<ResultadoDaConferencia> {
  const instrumento = aberta && instrumentoDaCobranca(aberta, cobranca);
  if (!aberta || !instrumento || cobranca.provedor_ref === null) return { ok: false, transitorio: false };
  let lida: CobrancaLida | null;
  try {
    lida = await instrumento.lerCobranca(aberta.ctx, cobranca.provedor_ref);
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    logger.warn("pagamentos.leitura_falhou", { cobranca_id: cobranca.id, status: e.status, codigo: e.codigo });
    if (e.transitorio || e.credencialInvalida || e.status === 401 || e.status === 403) return { ok: false, transitorio: e.transitorio };
    // Vai para o fim da fila: não pode calar a conferência das outras.
    await carimbarConferencia(admin, cobranca);
    return { ok: false, transitorio: false, soEsta: true };
  }
  if (lida === null) {
    // O gateway não conhece este id nesta conta: não é prova de nada. A equipe confere.
    await carimbarConferencia(admin, cobranca);
    if (cobranca.status !== "cancelada") {
      await avisarSobreCobranca(admin, cobranca.organization_id, cobranca.id, avisoSemMudanca("situacao_desconhecida", cobranca));
    }
    return { ok: true, mudou: false, cobranca, emAberto: false };
  }
  const r = await aplicarLeitura(admin, cobranca, lida, requestId);
  return { ok: true, ...r, emAberto: r.cobranca.status === "pendente" && (lida.situacao === "pendente" || lida.situacao === "atrasada") };
}
