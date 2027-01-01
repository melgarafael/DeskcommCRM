/**
 * A AGENDADA DESTE CONTATO VAI SER BARRADA PELO MODO DE TESTE DO NÚMERO? (#6926)
 *
 * No modo de teste, a mensagem agendada só sai para quem está na lista de teste
 * (a trava mora em `app/api/v1/messages/_handler.ts`). Aqui é a MESMA pergunta,
 * feita na hora de agendar e com as mesmas funções do envio: a conversa que o
 * cron escolheria (`resolverConversaConectada`), o telefone de destino e a
 * decisão do canal. Só informa; não muda quem recebe.
 *
 * É o retrato de agora: o modo pode mudar até o horário marcado. Leitura que
 * falhou lança — quem chama não pode ler o erro como "vai sair".
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { decidirPreGoLiveDoCanalViaSupabase } from "@/lib/ai/elegibilidade/consulta-pre-go-live";
import { enderecoDaUltimaRecebida, telefoneDoDestino } from "@/lib/channels/endereco-da-ultima-recebida";

import { resolverConversaConectada } from "./sessao-do-contato";

interface ConversaDoEnvio {
  is_group: boolean | null;
  channel_sessions: { provider: string | null } | null;
  contacts: { phone_number: string | null; wa_lid: string | null; social_identity: string | null } | null;
}

export async function agendadaSeraBarradaPeloModoDeTeste(
  admin: SupabaseClient,
  alvo: { organizationId: string; conversationId: string; contactId: string; channelSessionId: string },
): Promise<boolean> {
  const { organizationId, contactId } = alvo;
  // Sem conexão no ar, a referência é a da própria conversa: é ela que o envio espera voltar.
  const envio = (await resolverConversaConectada(admin, organizationId, contactId, alvo.channelSessionId, alvo.conversationId)) ?? {
    conversation_id: alvo.conversationId,
    channel_session_id: alvo.channelSessionId,
  };

  const { data, error } = await admin
    .from("conversations")
    .select(
      "is_group, channel_sessions:channel_session_id(provider), contacts:contact_id(phone_number, wa_lid, social_identity)",
    )
    .eq("organization_id", organizationId)
    .eq("id", envio.conversation_id)
    .maybeSingle();
  if (error) throw new Error(`conversa_do_envio_falhou: ${error.message}`);
  if (!data) throw new Error("conversa_do_envio_nao_encontrada");
  const conversa = data as unknown as ConversaDoEnvio;
  const contato = conversa.contacts;

  const ultimoRecebido = await enderecoDaUltimaRecebida(admin, {
    provider: conversa.channel_sessions?.provider,
    isGroup: conversa.is_group,
    organizationId,
    conversationId: envio.conversation_id,
    contactId,
  });
  const decisao = await decidirPreGoLiveDoCanalViaSupabase(admin, {
    organizationId,
    channelSessionId: envio.channel_session_id,
    contactPhoneNumber: ultimoRecebido
      ? telefoneDoDestino(ultimoRecebido, { phoneNumber: contato?.phone_number, waLid: contato?.wa_lid })
      : (contato?.phone_number ?? null),
    contactSocialIdentity: ultimoRecebido ? null : (contato?.social_identity ?? null),
  });
  return !decisao.permite;
}
