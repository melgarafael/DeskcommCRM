/**
 * O histórico da conversa do visitante, para a janela redesenhar depois de uma recarga.
 *
 * Sem isto, recarregar a página deixava a janela vazia: as mensagens já entregues não voltam
 * pelo fluxo (ele só entrega o que ainda está `sent`).
 *
 * ─── De quem é a conversa ──────────────────────────────────────────────────
 *
 * A conversa sai do TOKEN de visitante, exatamente como no fluxo (`conversaDoVisitante`): a
 * organização e a conexão vêm da linha da conexão, e a conversa é a de `channel = 'webchat'`,
 * daquela conexão, com `provider_conversation_id` igual ao visitante do token. Esta função não
 * recebe id de conversa nem de mensagem de quem chama: não há parâmetro por onde pedir a
 * conversa de outro visitante. O cliente é de service role, então toda consulta leva
 * `organization_id` e `conversation_id` à mão.
 *
 * ─── O que volta, e o que nunca volta ──────────────────────────────────────
 *
 * Voltam as últimas `LIMITE_DO_HISTORICO` mensagens de texto, imagem e documento, de entrada
 * (o que o visitante escreveu) e de saída já enviada, na ordem em que aconteceram.
 *
 * Não volta: nota interna (mora em `conversation_notes`, fora de `messages`); mensagem de
 * sistema e os demais tipos (o filtro é por lista fechada de `type`); mensagem revogada
 * (`revoked_at`); saída que ainda não saiu ou falhou (`queued`, `sending`, `failed`); e NADA
 * quando o contato da conversa foi anonimizado (o pedido de apagar vale também para a janela).
 *
 * Só há histórico se a conversa teve mensagem nas últimas 24 horas. Passado isso, a janela abre
 * limpa, como a de quem volta; nada é apagado no CRM.
 *
 * Anexo: a URL é assinada na hora por `montarEvento`, com a mesma conferência de posse do
 * fluxo. Falha ao assinar vira "arquivo indisponível", e o resto do histórico sai.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  conversaDoVisitante,
  montarEvento,
  saidaDaLinha,
  type AnexoDoEvento,
  type ConversaDoVisitanteParams,
  type LinhaDeSaida,
} from "./eventos";

/** Quantas mensagens, no máximo, voltam (as mais recentes). */
export const LIMITE_DO_HISTORICO = 50;
/** Conversa sem mensagem há mais tempo que isto não volta para a janela. */
export const VALIDADE_DO_HISTORICO_MS = 24 * 60 * 60 * 1000;
/** Teto do texto de cada mensagem no histórico. O visitante escreve até 2.000 caracteres. */
export const LIMITE_DO_TEXTO_NO_HISTORICO = 4000;

const TIPOS_DO_HISTORICO = ["text", "image", "document"];
/** Saída que de fato saiu. `queued`, `sending` e `failed` ficam de fora. */
const SAIDAS_ENVIADAS = new Set(["sent", "delivered", "read"]);

export interface MensagemDoHistorico {
  id: string;
  /** Quem escreveu: o próprio visitante, ou o atendimento (pessoa, IA ou automação). */
  de: "visitante" | "atendimento";
  texto: string;
  em: string;
  anexo?: AnexoDoEvento;
  anexo_indisponivel?: true;
}

export interface LerHistoricoParams extends ConversaDoVisitanteParams {
  agora: Date;
}

interface LinhaDoHistorico extends LinhaDeSaida {
  direction: string;
  status: string | null;
}

export async function lerHistoricoDoVisitante(
  admin: SupabaseClient,
  p: LerHistoricoParams,
): Promise<MensagemDoHistorico[]> {
  const conversationId = await conversaDoVisitante(admin, p);
  if (conversationId === null) return [];

  // Contato anonimizado: nada volta. A leitura que falha ou não acha o contato também devolve
  // vazio (falha FECHADA: na dúvida, a janela abre limpa).
  const { data: conversa, error: erroDaConversa } = await admin
    .from("conversations")
    .select("contact_id")
    .eq("organization_id", p.organizationId)
    .eq("id", conversationId)
    .maybeSingle();
  if (erroDaConversa) throw new Error("webchat_historico_conversa_falhou");
  const contactId = (conversa as { contact_id?: unknown } | null)?.contact_id;
  if (typeof contactId !== "string") return [];
  // Duas leituras simples, e não um embed: sem depender de qual relação o PostgREST escolheria.
  const { data: contato, error: erroDoContato } = await admin
    .from("contacts")
    .select("is_anonymized")
    .eq("organization_id", p.organizationId)
    .eq("id", contactId)
    .maybeSingle();
  if (erroDoContato) throw new Error("webchat_historico_contato_falhou");
  if ((contato as { is_anonymized?: unknown } | null)?.is_anonymized !== false) return [];

  const { data, error } = await admin
    .from("messages")
    .select("id, direction, status, type, body, created_at, media_storage_path, media_url, media_mime, metadata")
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", conversationId)
    .in("type", TIPOS_DO_HISTORICO)
    .in("direction", ["inbound", "outbound"])
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(LIMITE_DO_HISTORICO);
  if (error) throw new Error("webchat_historico_leitura_falhou");

  // Só o que a janela pode mostrar: o texto que o visitante escreveu e a saída que de fato saiu.
  const linhas = ((data ?? []) as LinhaDoHistorico[]).filter((l) =>
    l.direction === "inbound"
      ? l.type === "text"
      : l.direction === "outbound" && SAIDAS_ENVIADAS.has(l.status ?? ""),
  );
  // A regra das 24 horas olha a mensagem mais recente que VOLTARIA (a primeira da leitura): uma
  // saída que falhou agora não ressuscita uma conversa de ontem.
  const ultima = linhas[0];
  if (!ultima) return [];
  const idade = p.agora.getTime() - Date.parse(ultima.created_at);
  if (!Number.isFinite(idade) || idade > VALIDADE_DO_HISTORICO_MS) return [];

  const mensagens: MensagemDoHistorico[] = [];
  // Da mais antiga para a mais nova, que é a ordem em que a janela desenha.
  for (const linha of [...linhas].reverse()) {
    if (linha.direction === "inbound") {
      mensagens.push({ id: linha.id, de: "visitante", texto: cortar(linha.body), em: linha.created_at });
      continue;
    }
    const evento = await montarEvento(
      admin,
      { organizationId: p.organizationId, conversationId, agoraMs: p.agora.getTime() },
      saidaDaLinha(linha),
    );
    const mensagem: MensagemDoHistorico = { id: linha.id, de: "atendimento", texto: cortar(linha.body), em: linha.created_at };
    if (evento === null) {
      // Falha passageira ao assinar: no fluxo ela é tentada de novo; aqui, a mensagem sai sem o arquivo.
      mensagem.anexo_indisponivel = true;
    } else {
      if (evento.anexo) mensagem.anexo = evento.anexo;
      if (evento.anexo_indisponivel) mensagem.anexo_indisponivel = true;
    }
    mensagens.push(mensagem);
  }
  return mensagens;
}

function cortar(texto: string | null): string {
  return (texto ?? "").slice(0, LIMITE_DO_TEXTO_NO_HISTORICO);
}
