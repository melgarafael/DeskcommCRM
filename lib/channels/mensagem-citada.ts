import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A linha de `messages` que o cliente citou, pelo id do canal.
 *
 * O id pode estar DUAS vezes na mesma conversa (#7342): a unicidade é por
 * conexão (migration 9633), e a conversa muda de conexão quando o número volta
 * por outra (`fn_upsert_wa_conversation`), com as mensagens antigas ainda na
 * anterior. Vale a linha da conexão que recebeu a resposta; sem ela, a mais
 * recente. Um `.limit(1)` sem ordem deixaria essa escolha para o banco.
 *
 * Quem chama registra o erro no log do próprio canal.
 */
export async function buscarMensagemCitada(
  admin: SupabaseClient,
  alvo: {
    organizationId: string;
    conversationId: string;
    channelSessionId: string;
    externalId: string;
  },
): Promise<{ id: string | null; erro: string | null }> {
  const { data, error } = await admin
    .from("messages")
    .select("id, channel_session_id")
    .eq("organization_id", alvo.organizationId)
    .eq("conversation_id", alvo.conversationId)
    .eq("external_id", alvo.externalId)
    .order("created_at", { ascending: false });
  if (error) return { id: null, erro: error.message };
  const linhas = (data ?? []) as { id: string; channel_session_id: string }[];
  const citada = linhas.find((l) => l.channel_session_id === alvo.channelSessionId) ?? linhas[0];
  return { id: citada?.id ?? null, erro: null };
}
