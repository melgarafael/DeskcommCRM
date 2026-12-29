/**
 * CANCELAR: primeiro no gateway, depois aqui. Se o cliente pagou no meio do
 * caminho, o dinheiro vence: a linha segue a leitura e nunca fica "Cancelada".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";

import { lerCobranca, mudarSe, type Cobranca } from "./cobranca";
import { aplicarLeitura, contaDaCobranca, instrumentoDaCobranca } from "./conferir";
import { auditarCobranca, registrarNaLinhaDoTempo, tocarMensagens } from "./efeitos";

export type ResultadoDoCancelamento =
  | { ok: true; cobranca: Cobranca }
  | { ok: false; motivo: "nao_esta_aberta" | "sem_conta" | "gateway_fora" | "gateway_recusou"; cobranca: Cobranca };

export async function cancelarCobranca(
  admin: SupabaseClient,
  cobranca: Cobranca,
  quem: { userId: string; ator: Actor; requestId: string },
): Promise<ResultadoDoCancelamento> {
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
    const { cobranca: relida } = await aplicarLeitura(admin, cobranca, r.lida, quem.requestId);
    return { ok: false, motivo: relida.status === "pendente" ? "gateway_recusou" : "nao_esta_aberta", cobranca: relida };
  }
  const cancelada = await mudarSe(admin, cobranca, { status: "cancelada", cancelada_em: new Date().toISOString(), cancelada_por_user_id: quem.userId });
  if (cancelada === null) {
    const relida = (await lerCobranca(admin, cobranca.organization_id, cobranca.id)) ?? cobranca;
    return relida.status === "cancelada" ? { ok: true, cobranca: relida } : { ok: false, motivo: "nao_esta_aberta", cobranca: relida };
  }
  await registrarNaLinhaDoTempo(admin, cancelada, "charge_canceled", quem.ator);
  await auditarCobranca("pagamento.cobranca_cancelada", cancelada, quem, { onde: "crm" });
  await tocarMensagens(admin, cancelada);
  return { ok: true, cobranca: cancelada };
}
