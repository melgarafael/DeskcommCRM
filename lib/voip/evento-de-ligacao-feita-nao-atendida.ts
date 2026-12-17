/**
 * O EVENTO DA LIGAÇÃO FEITA QUE NINGUÉM ATENDEU — a ponte entre um sistema de
 * voz de FORA do CRM e o `event_log`.
 *
 * O par de `lib/voip/evento-de-ligacao-perdida.ts`, com o sentido trocado. Lá o
 * contato ligou para a empresa e ninguém atendeu; aqui a empresa ligou para o
 * contato e ele não atendeu. São fatos diferentes, com mensagens diferentes
 * ("vi que você ligou" contra "tentamos te ligar"), e por isso tipos
 * diferentes: reusar `voice_call.missed` mandaria a frase errada.
 *
 * Quem sabe do fato é o sistema de voz que fez a ligação, e ele avisa por token
 * de servidor (`app/api/v1/voice/ligacao-feita-nao-atendida/route.ts`). Esta
 * função só grava a linha: a rota já resolveu a organização pelo token e o
 * contato pelo telefone.
 *
 * O caminho de gravação é o mesmo do par: INSERT direto em `event_log`, com o
 * status default `pending`, que é o que o dreno do motor de automação enxerga.
 * `entity_kind = 'contact'` porque é o contato que a ação de mensagem precisa
 * no contexto (`buildContext` hidrata `context.contact` pela linha do evento).
 *
 * O payload leva o `contact_id`, o id da ligação NO SISTEMA DE VOZ
 * (`call_id`, texto opaco: não é um `voice_calls.id` do CRM) e o motivo. O
 * telefone não vai: a ficha do contato já tem o número, e o evento não precisa
 * repetir dado pessoal.
 *
 * UMA VEZ POR LIGAÇÃO. O sistema de voz pode repetir o aviso (timeout, fila que
 * reentrega). O índice único parcial `event_log_ligacao_feita_nao_atendida_unica`
 * (migration 9750) recusa a segunda linha do mesmo `call_id` na organização, e
 * a recusa (`23505`) volta aqui como `ja_publicado` — o resultado que quem
 * repete precisa ouvir, não um erro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import type { GatilhoDeAutomacao } from "@/lib/schemas/webhooks";

/**
 * O tipo no `event_log`, na regra e no rótulo da tela. O `satisfies` amarra o
 * produtor ao catálogo, como no par: renomear a chave em
 * `ENTIDADE_ESPERADA_POR_GATILHO` reprova a compilação aqui.
 */
export const EVENTO_LIGACAO_FEITA_NAO_ATENDIDA =
  "voice_call.outbound_unanswered" satisfies GatilhoDeAutomacao;

/** O código do Postgres para violação de unicidade. */
const VIOLACAO_DE_UNICIDADE = "23505";

export interface LigacaoFeitaNaoAtendida {
  organizationId: string;
  /** O contato que a empresa tentou alcançar, achado pelo telefone. */
  contactId: string;
  /** O id da ligação no sistema de voz que avisou. Opaco para o CRM. */
  callId: string;
  /** Quando a ligação terminou sem atendimento, em ISO-8601 UTC. */
  endedAt: string;
}

export type ResultadoDaPublicacao = "publicado" | "ja_publicado" | "falhou";

/** Publica `voice_call.outbound_unanswered`. Nunca lança. */
export async function publicarLigacaoFeitaNaoAtendida(
  admin: SupabaseClient,
  ligacao: LigacaoFeitaNaoAtendida,
): Promise<ResultadoDaPublicacao> {
  try {
    const { error } = await admin.from("event_log").insert({
      organization_id: ligacao.organizationId,
      event_type: EVENTO_LIGACAO_FEITA_NAO_ATENDIDA,
      entity_kind: "contact",
      entity_id: ligacao.contactId,
      payload: {
        contact_id: ligacao.contactId,
        call_id: ligacao.callId,
        end_reason: "no_answer",
        ended_at: ligacao.endedAt,
      },
    });
    if (!error) return "publicado";
    if (error.code === VIOLACAO_DE_UNICIDADE) return "ja_publicado";
    logger.warn("[voip.ligacao-feita-nao-atendida] o evento não foi publicado", {
      organization_id: ligacao.organizationId,
      call_id: ligacao.callId,
      error: error.message,
    });
    return "falhou";
  } catch (err) {
    logger.warn("[voip.ligacao-feita-nao-atendida] o evento não foi publicado", {
      organization_id: ligacao.organizationId,
      call_id: ligacao.callId,
      error: err instanceof Error ? err.message : String(err),
    });
    return "falhou";
  }
}
