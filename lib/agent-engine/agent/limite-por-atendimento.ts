/**
 * O CUSTO MÁXIMO POR ATENDIMENTO — o que quem opera lê quando ele para a IA.
 *
 * O padrão que ninguém escolheu (`CUSTO_PADRAO_CENTAVOS`) só avisa: o campo passou
 * muito tempo sem efeito, e nos modelos mais caros uma única etapa já passa dele.
 * Cortar por ele levaria para a equipe toda conversa de quem não pediu limite.
 *
 * Com o valor escolhido, dois desfechos, e os dois aparecem na Central:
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
import { corposJaRespondem } from './parada-apos-envio';

/** O padrão de `ai_agent_versions.cost_budget_cents`, no banco e no formulário. */
export const CUSTO_PADRAO_CENTAVOS = 50;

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

/**
 * O job já respondeu o cliente numa tentativa anterior? Vale perguntar só quando esta
 * execução ainda não enviou nada: aí o que está no `send_ledger` é das outras.
 * Leitura que falha responde `false` — na dúvida, a conversa vai para uma pessoa.
 */
export async function tentativaAnteriorRespondeu(
  db: Pick<pg.Pool, 'query'>,
  input: { organizationId: string; jobId: string; handoffKeywords: readonly string[]; log?: Logger },
): Promise<boolean> {
  try {
    const { rows } = await db.query<{ body: string | null }>(
      `select m.body
         from send_ledger s
         join messages m on m.id = s.crm_message_id and m.organization_id = s.organization_id
        where s.organization_id = $1 and s.job_id = $2 and s.status in ('accepted', 'queued')
        order by s.seq`,
      [input.organizationId, input.jobId],
    );
    return corposJaRespondem(rows.map((r) => r.body ?? ''), input.handoffKeywords);
  } catch (err) {
    input.log?.warn('custo máximo por atendimento: envios anteriores não puderam ser lidos', {
      job_id: input.jobId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Um aviso aberto por agente: o limite não foi escolhido, e nada foi interrompido. */
export async function avisarPadraoUltrapassado(
  db: Pick<pg.Pool, 'query'>,
  input: { organizationId: string; agentId: string; idioma: Idioma; log?: Logger },
): Promise<void> {
  await avisar(db, input, {
    title: 'Um atendimento deste agente passou de 50 centavos de dólar',
    body: 'Nada foi interrompido: o agente está com o custo máximo por atendimento no padrão, e o padrão só avisa. Para a IA parar ao chegar a um valor, escolha outro número em Freios de segurança, na tela do agente, e publique.',
    refKind: 'ai_agent',
    refId: input.agentId,
  });
}

/** Um aviso aberto por conversa. */
export async function avisarCorteDepoisDaResposta(
  db: Pick<pg.Pool, 'query'>,
  input: { organizationId: string; conversationId: string; idioma: Idioma; log?: Logger },
): Promise<void> {
  await avisar(db, input, {
    title: 'A IA parou no custo máximo depois de responder',
    body: 'O cliente recebeu a resposta, mas o atendimento chegou ao custo máximo definido no agente e a IA parou ali. A conversa continua com ela. Se isso se repetir, ajuste o limite em Freios de segurança, na tela do agente.',
    refKind: 'conversation',
    refId: input.conversationId,
  });
}

/** Nunca lança: o cliente já foi respondido. */
async function avisar(
  db: Pick<pg.Pool, 'query'>,
  ctx: { organizationId: string; idioma: Idioma; log?: Logger },
  aviso: { title: string; body: string; refKind: string; refId: string },
): Promise<void> {
  try {
    await insertInboxItem(
      db,
      ctx.organizationId,
      {
        ...aviso,
        kind: 'other',
        severity: 'warn',
        title: traduzir(aviso.title, ctx.idioma),
        body: traduzir(aviso.body, ctx.idioma),
      },
      'kind_ref_e_titulo',
    );
  } catch (err) {
    ctx.log?.warn('custo máximo por atendimento: aviso na Central não gravado', {
      ref_kind: aviso.refKind,
      ref_id: aviso.refId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
