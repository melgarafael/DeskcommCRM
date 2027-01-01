/**
 * CANCELAR: primeiro no gateway, depois aqui. Se o cliente pagou no meio do
 * caminho, o dinheiro vence: a linha segue a leitura e nunca fica "Cancelada".
 * Vencer (`expirada`) é o mesmo caminho, sem pessoa. A sugestão da IA nunca
 * existiu lá: só a linha muda.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";

import { lerCobranca, mudarSe, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import { aplicarLeitura, contaDaCobranca, instrumentoDaCobranca } from "./conferir";
import { auditarCobranca, emitirEvento, registrarNaLinhaDoTempo, tocarMensagens } from "./efeitos";
import { pesarCancelamento } from "./freio";

export type ResultadoDoCancelamento =
  | { ok: true; cobranca: Cobranca }
  | { ok: false; motivo: "nao_esta_aberta" | "sem_conta" | "gateway_fora" | "gateway_recusou"; cobranca: Cobranca };

export async function cancelarCobranca(
  admin: SupabaseClient,
  cobranca: Cobranca,
  quem: { userId: string | null; ator: Actor; requestId: string },
  fim: "cancelada" | "expirada" = "cancelada",
): Promise<ResultadoDoCancelamento> {
  const sugerida = cobranca.status === "sugerida";
  if (pelaChaveDaEmpresa(cobranca) && !sugerida) {
    // Não existe do lado de lá: só a linha muda, e só se ainda está aberta.
    if (cobranca.status !== "pendente") return { ok: false, motivo: "nao_esta_aberta", cobranca };
  } else if (!sugerida) {
    const r = await encerrarNoGateway(admin, cobranca, quem.requestId);
    if (!r.ok) return r;
  }
  const encerrada = await mudarSe(admin, cobranca, { status: fim, cancelada_em: new Date().toISOString(), cancelada_por_user_id: quem.userId });
  if (encerrada === null) {
    const relida = (await lerCobranca(admin, cobranca.organization_id, cobranca.id)) ?? cobranca;
    return relida.status === "cancelada" || relida.status === "expirada" ? { ok: true, cobranca: relida } : { ok: false, motivo: "nao_esta_aberta", cobranca: relida };
  }
  // A sugestão nunca chegou ao cliente: não há o que contar a ninguém.
  if (!sugerida) {
    await registrarNaLinhaDoTempo(admin, encerrada, "charge_canceled", quem.ator);
    await emitirEvento(admin, fim === "expirada" ? "pagamento.expirado" : "pagamento.cancelado", encerrada, true);
  }
  await auditarCobranca(fim === "expirada" ? "pagamento.cobranca_vencida" : "pagamento.cobranca_cancelada", encerrada, quem, { onde: "crm", ...(sugerida ? { sugestao: true } : {}) });
  await tocarMensagens(admin, encerrada);
  if (fim === "cancelada" && quem.userId !== null) await pesarCancelamento(admin, encerrada);
  return { ok: true, cobranca: encerrada };
}

/** Só o lado de lá: depois disto ninguém paga pelo link. A linha ainda não mudou. */
export async function encerrarNoGateway(admin: SupabaseClient, cobranca: Cobranca, requestId: string): Promise<ResultadoDoCancelamento> {
  if (cobranca.status !== "pendente" || cobranca.provedor_ref === null) return { ok: false, motivo: "nao_esta_aberta", cobranca };
  const aberta = await contaDaCobranca(admin, cobranca);
  const instrumento = aberta && instrumentoDaCobranca(aberta, cobranca);
  if (!aberta || !instrumento) return { ok: false, motivo: "sem_conta", cobranca };

  let r: Awaited<ReturnType<typeof instrumento.cancelarCobranca>>;
  try {
    r = await instrumento.cancelarCobranca(aberta.ctx, cobranca.provedor_ref);
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    logger.warn("pagamentos.cancelamento_falhou", { cobranca_id: cobranca.id, status: e.status, codigo: e.codigo });
    return { ok: false, motivo: e.transitorio ? "gateway_fora" : "gateway_recusou", cobranca };
  }
  if (!r.cancelada) {
    const { cobranca: relida } = await aplicarLeitura(admin, cobranca, r.lida, requestId);
    return { ok: false, motivo: relida.status === "pendente" ? "gateway_recusou" : "nao_esta_aberta", cobranca: relida };
  }
  return { ok: true, cobranca };
}
