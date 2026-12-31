/**
 * OS EVENTOS QUE UMA ASSINATURA SOCIAL PRECISA TER (#6283) E A MARCA DE QUE
 * ELA JÁ OS TEM (#6317).
 *
 * O comentário de post (`comment.received`) entrou na assinatura no #6283 para
 * a automação de comentário (#4075, #6281). Conexões criadas antes disso têm a
 * assinatura no provedor só com os eventos de mensagem, e o provedor nunca
 * entrega `comment.received` — por isso a tela precisa saber quais são antigas.
 *
 * Só o CRM sabe: a listagem `webhooks/settings` do provedor não prova quais
 * eventos uma assinatura tem (o repo só lê `_id`, `url` e `isActive` dela). A
 * prova é a lista que o CRM gravou em `metadata.social_webhook_events` ao criar
 * ou ressincronizar. Ausente = assinatura anterior ao #6283.
 */
import { EVENTO_DE_COMENTARIO } from "../zernio/comentario";

export const EVENTOS_DO_WEBHOOK_SOCIAL = [
  "message.received",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  EVENTO_DE_COMENTARIO,
] as const;

/** A assinatura deste canal já foi criada com a lista atual de eventos? */
export function assinaturaTemOsEventos(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  const gravados = metadata?.social_webhook_events;
  return (
    Array.isArray(gravados) && EVENTOS_DO_WEBHOOK_SOCIAL.every((evento) => gravados.includes(evento))
  );
}
