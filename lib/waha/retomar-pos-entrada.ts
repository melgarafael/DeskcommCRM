/**
 * Retomada conservadora de uma mensagem WAHA gravada cujo processamento foi
 * interrompido. O id do arquivo e gravado pelo servidor no INSERT da mensagem.
 * Nao recupera mensagens legadas sem esse marco, nem dispara conversa atendida.
 * O portao de ingestao de replica unica serializa a decisao e o efeito.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { lancarFalhaDeIngestao, PREFIXO_TRANSITORIA } from "@/lib/waha/falha-transitoria";

export type MensagemGravadaWaha = {
  id: string;
  contact_id: string;
  conversation_id: string;
  channel_session_id: string;
  body: string | null;
  sent_at: string;
  metadata?: unknown;
};

export const CHAVE_ARQUIVO_WAHA = "waha_ingress_archive_id";
export function arquivoOriginal(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const v = (metadata as Record<string, unknown>)[CHAVE_ARQUIVO_WAHA];
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null;
}

export async function retomarPosEntradaWaha(
  admin: SupabaseClient,
  ctx: { organizationId: string; channelSessionId: string; arquivoAtual: string; externalId: string },
  mensagem: MensagemGravadaWaha,
  aplicar: () => Promise<void>,
): Promise<boolean> {
  const original = arquivoOriginal(mensagem.metadata);
  if (!original || mensagem.channel_session_id !== ctx.channelSessionId || !mensagem.conversation_id) return false;

  const { data: arquivo, error: erroArquivo } = await admin
    .from("webhook_events_log").select("id,status,error_message")
    .eq("organization_id", ctx.organizationId)
    .eq("channel_session_id", ctx.channelSessionId)
    .eq("provider", "waha").eq("external_id", ctx.externalId).eq("id", original).maybeSingle();
  if (erroArquivo) lancarFalhaDeIngestao("retomar arquivo WAHA", erroArquivo);
  // Só um arquivo explicitamente recuperável. Um evento processado, recusado,
  // morto ou já podado não autoriza refazer efeitos de negócio.
  if (!arquivo || arquivo.status !== "error" ||
      typeof arquivo.error_message !== "string" ||
      !arquivo.error_message.startsWith(PREFIXO_TRANSITORIA)) return false;

  const { data: despacho, error: erroDespacho } = await admin
    .from("event_log").select("id")
    .eq("organization_id", ctx.organizationId).eq("entity_kind", "message")
    .eq("entity_id", mensagem.id).eq("event_type", "ai_agent.dispatch_requested")
    .limit(1).maybeSingle();
  if (erroDespacho) lancarFalhaDeIngestao("retomar leitura despacho WAHA", erroDespacho);
  if (despacho) return false; // Inclusive se o RPC anterior gravou, mas a resposta HTTP se perdeu.

  const { data: ultima, error: erroUltima } = await admin
    .from("messages").select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("conversation_id", mensagem.conversation_id)
    .neq("type", "reaction")
    .order("sent_at", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false }).limit(1).maybeSingle();
  if (erroUltima) lancarFalhaDeIngestao("retomar ultima mensagem WAHA", erroUltima);
  if (ultima?.id !== mensagem.id) return false; // Nova entrada ou saída já superou o turno.

  // Mesmo pós-entrada do caminho normal, inclusive opt-out, pessoal, menu e
  // canal desativado. O worker ainda reavalia toda a elegibilidade e o humano.
  await aplicar();

  // A rota vai gravar o desfecho do arquivo atual. Se foi uma reentrega com
  // outro id, encerre também o original para não repetir efeitos sem despacho
  // (por exemplo, menu ou contato pessoal).
  if (original !== ctx.arquivoAtual) {
    const { error } = await admin.from("webhook_events_log")
      .update({ status: "processed", error_message: null })
      .eq("organization_id", ctx.organizationId)
      .eq("channel_session_id", ctx.channelSessionId)
      .eq("provider", "waha").eq("external_id", ctx.externalId).eq("id", original).eq("status", "error");
    if (error) lancarFalhaDeIngestao("retomar concluir arquivo WAHA", error);
  }
  return true;
}
