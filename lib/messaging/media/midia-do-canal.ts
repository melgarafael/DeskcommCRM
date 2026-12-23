/**
 * O arquivo desta mensagem está no CANAL? Só então se pede ao adapter que o baixe.
 *
 * Vem do canal a mensagem que a ingestão gravou: a recebida, a que a pessoa mandou
 * pelo celular (saída, `sent_via = external_device`) e a automática que o canal
 * contou (`automation`, com a marca que só a ingestão escreve). A que saiu daqui por
 * `media_url` tem o arquivo no próprio endereço dela, não no canal.
 *
 * `automation` precisa da marca porque é também o valor do envio de regra e de fluxo
 * (`origemDaMensagem`); nas mensagens dessa origem a sessão só muda a marca de ocultar
 * (migration 9788), então a marca é do servidor.
 */
export function midiaVeioDoCanal(m: {
  direction: string | null;
  sent_via: string | null;
  metadata: unknown;
}): boolean {
  if (m.direction === "inbound" || m.sent_via === "external_device") return true;
  if (m.sent_via !== "automation") return false;
  const marcas = (m.metadata ?? {}) as Record<string, unknown>;
  return marcas.ignorada_pela_lista_do_canal === true || Array.isArray(marcas.provider_attachments);
}
