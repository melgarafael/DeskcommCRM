/**
 * Formato e validações puras do canal de e-mail (issue #1121, fatia T1).
 *
 * Ficam fora do adapter para o driver Resend e o adapter compartilharem a
 * MESMA régua de endereço, assunto, HTML e cabeçalhos do fio, sem import
 * circular entre os dois. Nenhuma função aqui fala com rede ou banco.
 */
import type { OutboundEnvelope } from "../types";

/** Assunto mínimo exigido pelo provedor quando a conversa não tem um. */
export const ASSUNTO_SEM_ASSUNTO = "(sem assunto)";

/**
 * Normaliza e valida um endereço de e-mail.
 *
 * Devolve `null` quando não há endereço utilizável: vazio, com caractere de
 * cabeçalho (o mesmo cuidado de `fromAddress`, em `lib/email/resend.ts`) ou sem
 * a forma `local@dominio.tld`. Quem chama trata `null` como "não há
 * destinatário/remetente", nunca como endereço a consertar.
 */
export function normalizarEmail(valor: string | null | undefined): string | null {
  const endereco = (valor ?? "").trim().toLowerCase();
  if (endereco.length === 0) return null;
  if (/[<>"\r\n,;\s]/.test(endereco)) return null;
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(endereco)) return null;
  return endereco;
}

/**
 * Um id de mensagem de e-mail no formato de cabeçalho RFC 5322 (`<...>`).
 *
 * O id que o provedor entrega pode vir sem os sinais de ângulo; envolvê-lo é o
 * que faz o cliente de e-mail do outro lado reconhecer o fio. Caractere de
 * cabeçalho ou espaço recusa o id em vez de montar um cabeçalho inválido.
 */
function messageIdDeCabecalho(id: string | null | undefined): string | null {
  const bruto = (id ?? "").trim();
  if (bruto.length === 0) return null;
  if (/[\s<>",;]/.test(bruto)) return null;
  return `<${bruto}>`;
}

/**
 * `In-Reply-To`/`References` do fio, quando a conversa tem ids do provedor.
 *
 * `replyToExternalId` é a mensagem que ESTA responde; `providerConversationId`
 * é o id do fio. Sem nenhum dos dois a mensagem sai solta (é o primeiro
 * contato), e um id inválido é ignorado em vez de recusar o envio — o fio é o
 * enfeite que mantém a resposta na conversa certa, nunca condição de envio.
 */
export function cabecalhosDoFio(
  envelope: Pick<OutboundEnvelope, "replyToExternalId" | "providerConversationId">,
): Record<string, string> {
  const resposta = messageIdDeCabecalho(envelope.replyToExternalId);
  const conversa = messageIdDeCabecalho(envelope.providerConversationId);
  const cabecalhos: Record<string, string> = {};
  const respondida = resposta ?? conversa;
  if (respondida) cabecalhos["In-Reply-To"] = respondida;
  const referencias = Array.from(new Set([conversa, resposta].filter((id): id is string => !!id)));
  if (referencias.length > 0) cabecalhos.References = referencias.join(" ");
  return cabecalhos;
}

/** Sanitiza o assunto: uma linha só, e o literal do contrato quando vazio. */
export function assuntoDoEmail(subject: string | null | undefined): string {
  const assunto = (subject ?? "").replace(/[\r\n]+/g, " ").trim();
  return assunto.length > 0 ? assunto : ASSUNTO_SEM_ASSUNTO;
}

/** O texto puro em HTML, com o conteúdo do cliente escapado. */
export function textoEmHtml(texto: string): string {
  const escapado = texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return `<div style="white-space:pre-wrap">${escapado}</div>`;
}
