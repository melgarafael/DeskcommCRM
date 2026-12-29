/**
 * O CUSTO MÁXIMO POR ATENDIMENTO — o que quem opera lê quando ele para a IA.
 *
 * Dois desfechos, e os dois aparecem na Central:
 *
 *   - o cliente ainda não tinha resposta: a escolta do turno
 *     (`comHandoffSeOrcamentoAcabar`) avisa o cliente e passa a conversa para uma
 *     pessoa, como já fazia com o teto mensal. Aqui moram só os textos;
 *   - o cliente já tinha sido respondido: a conversa continua com a IA, e fica o
 *     aviso abaixo, porque alguma tarefa interna pode não ter terminado.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import type { Idioma } from '@/lib/i18n/idiomas';

import { insertInboxItem } from '../db/repository';
import type { Logger } from '../obs/logger';

/** Vocabulário do recibo do turno (`recibo-do-traco.ts`). */
export const ABORTO_POR_CUSTO = 'cost_budget_exceeded';

export const TITULO_DO_HANDOFF_POR_CUSTO =
  'Custo máximo por atendimento atingido — assumir a conversa';

/** Texto fixo, como o do teto mensal: não se paga modelo para explicar que o gasto acabou. */
export const RESUMO_DO_HANDOFF_POR_CUSTO =
  'A IA parou porque este atendimento chegou ao custo máximo definido no agente — o lead NÃO ' +
  'pediu atendimento humano. Assuma a conversa; para devolvê-la ao atendimento automático, ' +
  'ajuste "Custo máximo por atendimento" em Freios de segurança, na tela do agente, e use ' +
  '"Devolver ao automático" no cabeçalho da conversa.';

/** Um aviso aberto por conversa. Nunca lança: o cliente já foi respondido. */
export async function avisarCorteDepoisDaResposta(
  db: Pick<pg.Pool, 'query'>,
  input: { organizationId: string; conversationId: string; idioma: Idioma; log?: Logger },
): Promise<void> {
  try {
    await insertInboxItem(
      db,
      input.organizationId,
      {
        kind: 'other',
        severity: 'warn',
        title: traduzir('A IA parou no custo máximo depois de responder', input.idioma),
        body: traduzir(
          'O cliente recebeu a resposta, mas o atendimento chegou ao custo máximo definido no agente e a IA parou ali. A conversa continua com ela. Se isso se repetir, ajuste o limite em Freios de segurança, na tela do agente.',
          input.idioma,
        ),
        refKind: 'conversation',
        refId: input.conversationId,
      },
      'kind_ref_e_titulo',
    );
  } catch (err) {
    input.log?.warn('custo máximo por atendimento: aviso na Central não gravado', {
      conversation_id: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
