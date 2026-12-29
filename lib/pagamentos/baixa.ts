/**
 * BAIXA À MÃO: quem gerencia diz que recebeu. Dois casos: a cobrança aberta que o
 * cliente pagou de outro jeito, e o dinheiro "a conferir" que a equipe aceitou.
 *
 * A aberta é apagada no gateway ANTES: senão o cliente ainda poderia pagar pelo
 * link. Se ele já pagou, a leitura vence e a baixa não acontece. Nada vai ao
 * cliente: só pagamento conferido no gateway fala com ele.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";

import { encerrarNoGateway, type ResultadoDoCancelamento } from "./cancelar";
import { lerCobranca, mudarSe, type Cobranca } from "./cobranca";
import { moverParaGanho } from "./confirmar";
import { PREFIXO_DA_BAIXA } from "./desfecho";
import { auditarCobranca, emitirEvento, registrarNaLinhaDoTempo, tocarMensagens } from "./efeitos";
import { registrarVendaDaCobranca } from "./venda";
import type { MotivoDeBaixa } from "./vocabulario";

export async function darBaixa(
  admin: SupabaseClient,
  cobranca: Cobranca,
  motivo: MotivoDeBaixa,
  quem: { userId: string; ator: Actor; requestId: string },
): Promise<ResultadoDoCancelamento> {
  const aberta = cobranca.status === "pendente";
  if (!aberta && cobranca.status !== "a_conferir") return { ok: false, motivo: "nao_esta_aberta", cobranca };
  // Modo manual e Pix da empresa não têm o que apagar.
  if (aberta && cobranca.gateway_id !== null) {
    const r = await encerrarNoGateway(admin, cobranca, quem.requestId);
    if (!r.ok) return r;
  }
  const paga = await mudarSe(admin, cobranca, {
    status: "paga",
    prova: "baixa_manual",
    baixa_motivo: motivo,
    baixado_por_user_id: quem.userId,
    pago_em: cobranca.pago_em ?? new Date().toISOString(),
    ...(aberta ? { valor_pago_cents: cobranca.valor_cents, external_id: `${PREFIXO_DA_BAIXA}${cobranca.id}` } : {}),
  });
  if (paga === null) {
    return { ok: false, motivo: "nao_esta_aberta", cobranca: (await lerCobranca(admin, cobranca.organization_id, cobranca.id)) ?? cobranca };
  }
  await registrarVendaDaCobranca(admin, paga, quem.requestId);
  const movido = paga.ao_pagar === "ganhar_negocio" ? await moverParaGanho(admin, paga) : undefined;
  await registrarNaLinhaDoTempo(admin, paga, "payment_confirmed", quem.ator, movido);
  await auditarCobranca("pagamento.baixa_manual", paga, quem, { baixa: motivo, negocio: movido?.moveu ? "movido" : (movido?.motivo ?? "nao_se_aplica") });
  await emitirEvento(admin, "pagamento.pago", paga, true);
  await tocarMensagens(admin, paga);
  return { ok: true, cobranca: paga };
}
