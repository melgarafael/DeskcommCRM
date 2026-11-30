/**
 * "ESTE NÚMERO TEM WHATSAPP?" — a pergunta do check-exists, na sessão que vai
 * hospedar a conversa (#5335).
 *
 * ─── Por que esta pergunta existe aqui ─────────────────────────────────────
 *
 * A porta `manual` de `lib/contacts/conversa-ao-criar.ts` abre a conversa da
 * ficha assim que ela é gravada. Até a #5335 ela abria SEM perguntar ao canal,
 * e o número sem WhatsApp ganhava uma conversa vazia no Inbox — o
 * `open-with-contact` recusava depois, mas a thread já existia.
 *
 * ─── Por que a resposta é `boolean | null`, e não `boolean` ────────────────
 *
 * A mesma régua do `check-exists` do envio (`lib/waha/resolve-contact-whatsapp-id.ts`,
 * `numeroTemContaNoWhatsapp`): `false` só quando o transporte RESPONDEU que não
 * existe. Falha de rede, transporte não configurado, canal que não confere
 * número ou linha ilegível respondem `null` = "não deu para saber", e quem
 * chama decide — aqui, abrir como antes. Tratar falha como "não tem" trocaria
 * uma conversa vazia por um cadastro que nunca abre conversa quando o WAHA
 * pisca.
 *
 * ─── Por que não é uma chamada de rede a mais por cadastro ─────────────────
 *
 * É UMA consulta por requisição de criação, feita depois de escolher a sessão
 * (a mesma que hospedaria a conversa) e nunca repetida: o resultado pode voltar
 * ao chamador (`ContatoRecemCriado.whatsappConfirmado`) e a porta não pergunta
 * de novo. O check positivo também é memorizado pelo transporte e reaproveitado
 * pelo envio — perguntar antes de abrir não duplica o check do `send`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CHANNEL_SESSION_REF_COLUMNS,
  getAdapter,
  provedoresQueConferemNumero,
  resolveSessionRef,
  type ChannelSessionRef,
} from "@/lib/channels";

/** `true` tem conta, `false` não tem, `null` não deu para saber. */
export type VereditoDoNumero = boolean | null;

/**
 * Pergunta ao transporte da SESSÃO se o telefone tem conta. Nunca lança:
 * qualquer tropeço vira `null` ("não deu para saber"), nunca `false`.
 */
export async function numeroTemWhatsappNaSessao(
  supabase: SupabaseClient,
  p: { organizationId: string; sessionId: string; phoneNumber: string },
): Promise<VereditoDoNumero> {
  try {
    const { data, error } = await supabase
      .from("channel_sessions")
      .select(`id, provider, ${CHANNEL_SESSION_REF_COLUMNS}`)
      .eq("organization_id", p.organizationId)
      .eq("id", p.sessionId)
      .maybeSingle();
    if (error || !data) return null;

    const sessao = data as ChannelSessionRef & { id: string; provider: string | null };
    // Canal que não confere número (Instagram, Telegram, chat do site) não tem
    // o que responder: a conversa abre como sempre abriu.
    if (!sessao.provider || !provedoresQueConferemNumero().includes(sessao.provider)) {
      return null;
    }
    const adapter = getAdapter(sessao.provider);
    if (typeof adapter.numeroTemConta !== "function") return null;

    return await adapter.numeroTemConta({
      organizationId: p.organizationId,
      sessionRef: resolveSessionRef(sessao),
      phone: p.phoneNumber,
    });
  } catch {
    return null;
  }
}
