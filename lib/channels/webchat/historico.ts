/**
 * O histórico da conversa do visitante, para a janela redesenhar depois de uma recarga.
 *
 * Sem isto, recarregar a página deixava a janela vazia: as mensagens já entregues não voltam
 * pelo fluxo (ele só entrega o que ainda está `sent` e o que saiu há pouco por outra janela).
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
 * As 24 horas são uma JANELA, e não só um portão: a consulta tem piso em `agora - 24 h`, então
 * mensagem mais velha que isso nunca volta, mesmo numa conversa que continua viva. Conversa sem
 * nada nas últimas 24 horas abre limpa, como a de quem volta; nada é apagado no CRM.
 *
 * Todo filtro (direção, tipo, status, revogada, piso de data) vai na CONSULTA, antes do limite:
 * cinquenta saídas que falharam agora há pouco não tomam o lugar das mensagens que valem.
 *
 * Anexo: a URL é assinada na hora por `montarEvento`, com a mesma conferência de posse do
 * fluxo, todas em paralelo. Falha ao assinar vira "arquivo indisponível" só naquela mensagem, e
 * o resto do histórico sai.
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
/** Mensagem mais velha que isto não volta para a janela. */
export const VALIDADE_DO_HISTORICO_MS = 24 * 60 * 60 * 1000;
/** Teto do texto de cada mensagem no histórico. O visitante escreve até 2.000 caracteres. */
export const LIMITE_DO_TEXTO_NO_HISTORICO = 4000;

const TIPOS_DO_HISTORICO = ["text", "image", "document"];
/** Saída que de fato saiu. `queued`, `sending` e `failed` ficam de fora. */
const STATUS_DE_SAIDA_ENVIADA = ["sent", "delivered", "read"];
const SAIDAS_ENVIADAS = new Set(STATUS_DE_SAIDA_ENVIADA);
const COLUNAS =
  "id, direction, status, type, body, created_at, media_storage_path, media_url, media_mime, metadata";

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

  // Piso da janela de 24 horas, na própria consulta.
  const piso = new Date(p.agora.getTime() - VALIDADE_DO_HISTORICO_MS).toISOString();
  // Duas consultas simples (o que o visitante escreveu; o que o atendimento enviou), cada uma
  // com TODOS os filtros antes do limite, em paralelo. Juntas e reordenadas, dão as 50 últimas.
  const comuns = () =>
    admin
      .from("messages")
      .select(COLUNAS)
      .eq("organization_id", p.organizationId)
      .eq("conversation_id", conversationId)
      .is("revoked_at", null)
      .gte("created_at", piso);
  const [entradas, saidas] = await Promise.all([
    comuns()
      .eq("direction", "inbound")
      .eq("type", "text")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(LIMITE_DO_HISTORICO),
    comuns()
      .eq("direction", "outbound")
      .in("type", TIPOS_DO_HISTORICO)
      .in("status", STATUS_DE_SAIDA_ENVIADA)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(LIMITE_DO_HISTORICO),
  ]);
  if (entradas.error || saidas.error) throw new Error("webchat_historico_leitura_falhou");

  const pisoMs = Date.parse(piso);
  const linhas = [...((entradas.data ?? []) as LinhaDoHistorico[]), ...((saidas.data ?? []) as LinhaDoHistorico[])]
    // A mesma régua da consulta, conferida de novo na linha: o que não deveria ter vindo não sai.
    .filter((l) => {
      const em = Date.parse(l.created_at);
      if (!Number.isFinite(em) || em < pisoMs) return false;
      return l.direction === "inbound"
        ? l.type === "text"
        : l.direction === "outbound" && SAIDAS_ENVIADAS.has(l.status ?? "") && TIPOS_DO_HISTORICO.includes(l.type);
    })
    // As mais recentes primeiro, para o corte; depois, da mais antiga para a mais nova.
    .sort((x, y) => (x.created_at === y.created_at ? (x.id < y.id ? 1 : -1) : x.created_at < y.created_at ? 1 : -1))
    .slice(0, LIMITE_DO_HISTORICO)
    .reverse();

  // As assinaturas dos anexos saem em paralelo; a ordem das mensagens é a da lista.
  return Promise.all(
    linhas.map(async (linha): Promise<MensagemDoHistorico> => {
      const mensagem: MensagemDoHistorico = {
        id: linha.id,
        de: linha.direction === "inbound" ? "visitante" : "atendimento",
        texto: cortar(linha.body),
        em: linha.created_at,
      };
      if (linha.direction === "inbound") return mensagem;
      // `montarEvento` nunca lança; ainda assim, a falha de UMA assinatura fica nela.
      const evento = await montarEvento(
        admin,
        { organizationId: p.organizationId, conversationId, agoraMs: p.agora.getTime() },
        saidaDaLinha(linha),
      ).catch(() => null);
      if (evento === null) {
        // Falha passageira ao assinar: no fluxo ela é tentada de novo; aqui, a mensagem sai sem o
        // arquivo. Mensagem só de texto não passa por assinatura e nunca chega aqui como falha.
        if (linha.type !== "text") mensagem.anexo_indisponivel = true;
        return mensagem;
      }
      if (evento.anexo) mensagem.anexo = evento.anexo;
      if (evento.anexo_indisponivel) mensagem.anexo_indisponivel = true;
      return mensagem;
    }),
  );
}

function cortar(texto: string | null): string {
  return (texto ?? "").slice(0, LIMITE_DO_TEXTO_NO_HISTORICO);
}
