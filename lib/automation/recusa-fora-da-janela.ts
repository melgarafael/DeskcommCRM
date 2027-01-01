/**
 * A AUTOMAÇÃO FORA DA JANELA DE 24 HORAS (#7583).
 *
 * A plataforma aceita o texto livre e recusa a ENTREGA depois (131047): quem só
 * olha a resposta do envio registra "Sucesso" para uma mensagem que não chegou.
 * As duas ações que escrevem ao cliente perguntam aqui antes de enviar, e a ação
 * da IA antes de pagar o modelo. O handler de envio tem o mesmo piso; o que esta
 * conferência acrescenta é o motivo na Atividade e o aviso na Central.
 *
 * O desfecho leva o CÓDIGO, e não a frase: o recibo troca texto que não conhece
 * por `internal_error`. Quem traduz é o mapa da aba Atividade.
 */
import { avisarEnvioQueFalhou } from "@/lib/automation/desfecho-do-envio";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { recusaDeMidiaForaDaJanela } from "@/lib/messaging/media/recusa-de-midia-fora-da-janela";

const MOTIVO =
  "O cliente não escreveu nas últimas 24 horas. Fora desse prazo, o WhatsApp oficial só aceita modelo aprovado, e as redes sociais não aceitam mensagem da empresa. Nada foi enviado.";

/** O desfecho da recusa, com a Central avisada; `null` quando o texto livre pode sair. */
export async function recusarForaDaJanela(
  ctx: ActionCtx,
  tipo: string,
  conversationId: string,
): Promise<ActionResultDetail | null> {
  const recusa = await recusaDeMidiaForaDaJanela(ctx.admin, {
    organizationId: ctx.organizationId,
    conversationId,
    agora: new Date(),
  });
  if (!recusa) return null;
  await avisarEnvioQueFalhou(ctx.admin, {
    organizationId: ctx.organizationId,
    ruleName: ctx.ruleName,
    conversationId,
    motivo: MOTIVO,
  });
  return {
    type: tipo,
    status: "failed",
    error: "janela_fechada",
    detail: { reason: "janela_fechada", conversation_id: conversationId },
  };
}
