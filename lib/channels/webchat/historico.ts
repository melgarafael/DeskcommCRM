/**
 * A conversa do visitante, para a janela redesenhá-la quando ele muda de página ou volta ao site
 * (spec 36, F6). O stream (`eventos.ts`) só leva resposta nova; sem isto a janela abria vazia no
 * meio do atendimento.
 *
 * A conversa sai do TOKEN, como no stream. Só texto, dos dois lados: nota interna mora em outra
 * tabela, `system` tem `type` próprio, e o que está `sending`, `queued` ou `failed` não chegou ao
 * visitante. Não marca nada como entregue: disso cuida o stream.
 *
 * O cliente é de service role: a consulta filtra `organization_id` e `conversation_id` à mão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { conversaDoVisitante, type ConversaDoVisitanteParams } from "./eventos";

export const LIMITE_DO_HISTORICO = 50;

export interface MensagemDoHistorico {
  /** Do visitante: o `mensagem_id` que a janela gerou. Da equipe: o id da mensagem, o do stream. */
  id: string;
  autor: "visitante" | "atendente";
  texto: string;
  em: string;
}

/** As últimas mensagens da conversa do visitante, da mais antiga à mais nova. */
export async function lerHistorico(
  admin: SupabaseClient,
  p: ConversaDoVisitanteParams,
): Promise<MensagemDoHistorico[]> {
  const conversationId = await conversaDoVisitante(admin, p);
  if (conversationId === null) return [];

  const { data, error } = await admin
    .from("messages")
    .select("id, external_id, direction, body, created_at")
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", conversationId)
    .eq("type", "text")
    .in("status", ["sent", "delivered", "read"])
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(LIMITE_DO_HISTORICO);
  if (error) throw new Error("webchat_leitura_do_historico_falhou");

  const linhas = (data ?? []) as Array<{
    id: string;
    external_id: string | null;
    direction: string;
    body: string | null;
    created_at: string;
  }>;
  const prefixo = `wc:${p.channelSessionId}:${p.visitanteId}:`;
  return linhas
    .filter((l) => l.body)
    .map((l): MensagemDoHistorico => {
      const doVisitante = l.direction === "inbound";
      return {
        id: doVisitante && l.external_id?.startsWith(prefixo) ? l.external_id.slice(prefixo.length) : l.id,
        autor: doVisitante ? "visitante" : "atendente",
        texto: l.body ?? "",
        em: l.created_at,
      };
    })
    .reverse();
}
