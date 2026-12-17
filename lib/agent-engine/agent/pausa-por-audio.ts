/**
 * ÁUDIO PAUSA A IA — opção do agente (`trigger_config.pausar_em_audio`).
 *
 * Quem não tem como transcrever áudio (ou quer ouvir o cliente em pessoa) liga a
 * opção: chegou um áudio, a conversa vai para a equipe SEM nenhuma mensagem ao
 * cliente, nem o aviso padrão da passagem. Ausente ⇒ nada muda.
 */
import type pg from 'pg';

import { traduzir } from '@/lib/i18n/dicionario';
import { montarBriefingDaPassagem } from '@/lib/escalacao/briefing-da-passagem';
import { lerMarcaDeRetomada } from '@/lib/routing/retomada-da-ia';
import { instanteDoBanco } from '@/lib/tempo/agora';

import { performHumanHandoff } from './human-handoff';

/**
 * Áudio do cliente ainda sem resposta nossa. Três cortes, e o áudio tem de ser
 * mais novo que os três:
 *
 *  1. a última saída NÃO falhada — alguém (IA ou pessoa) já respondeu depois;
 *  2. a última passagem — o áudio que causou a passagem não pausa de novo;
 *  3. a última DEVOLUÇÃO ao automático (`conversations.metadata.ia_retomada`, a
 *     marca que toda devolução grava) — áudio que chegou com a conversa já com a
 *     equipe é mais novo que a passagem; sem este corte, devolver sem responder
 *     pelo CRM faria a próxima mensagem do cliente pausar de novo, calada.
 *
 * O corte 3 é comparado aqui e não no SQL: `metadata` é jsonb livre, e um cast
 * para `timestamptz` de um valor torto derrubaria o turno. `lerMarcaDeRetomada`
 * devolve `null` para marca torta — e sem marca valem só os cortes 1 e 2.
 *
 * Não há corte por tempo: áudio antigo que nunca teve resposta, passagem nem
 * devolução depois dele ainda conta (a mesma régua de "pendente" do turno).
 */
export async function temAudioSemResposta(
  db: pg.Pool,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const { rows } = await db.query<{ audio_em: Date | string | null; metadata: unknown }>(
    `select m.created_at as audio_em, c.metadata
       from messages m
       join conversations c on c.organization_id = m.organization_id and c.id = m.conversation_id
      where m.organization_id = $1 and m.conversation_id = $2
        and m.direction = 'inbound' and m.type = 'audio'
        and m.created_at > coalesce((select max(o.created_at) from messages o
              where o.organization_id = $1 and o.conversation_id = $2
                and o.direction = 'outbound' and o.status <> 'failed'), '-infinity')
        and m.created_at > coalesce((select max(p.criado_em) from passagens_de_atendimento p
              where p.organization_id = $1 and p.conversation_id = $2), '-infinity')
      order by m.created_at desc
      limit 1`,
    [organizationId, conversationId],
  );
  const maisNovo = rows[0];
  if (!maisNovo) return false;
  const devolucao = lerMarcaDeRetomada(maisNovo.metadata);
  // Os dois carimbos passam pela borda canônica: `created_at` chega como `Date`
  // do driver `pg` (e como string no dublê), a marca é ISO do jsonb.
  const audio = instanteDoBanco(maisNovo.audio_em);
  const corte = devolucao ? instanteDoBanco(devolucao.em) : null;
  if (audio === null || corte === null) return true;
  return new Date(audio).getTime() > new Date(corte).getTime();
}

export async function passarAudioParaEquipe(
  db: pg.Pool,
  ids: { tenantId: string; leadId: string; conversationId: string },
  opts: { idioma: Parameters<typeof traduzir>[1]; log: Parameters<typeof performHumanHandoff>[2]['log'] },
): Promise<void> {
  const briefing = montarBriefingDaPassagem({
    checkpoint: null,
    pendentesDoCliente: [],
    motivo: {
      codigo: 'verificacao_manual',
      texto: traduzir('O cliente mandou um áudio. A IA parou sem responder.', opts.idioma),
    },
    idioma: opts.idioma,
  });
  await performHumanHandoff(db, ids, {
    reason: 'audio_do_cliente',
    conversationSummary: briefing.body,
    inboxTitle: 'Cliente mandou áudio — ouvir e responder',
    passagem: { origem: 'runtime_nativo', motivoCodigo: 'verificacao_manual', briefing },
    // Silêncio PEDIDO pela organização (a opção do agente): o desfecho é declarado,
    // não omitido. O aviso da Central diz que o cliente não foi avisado e por quê
    // (`FRASE_DO_PORQUE_DO_AVISO.opcao_audio_sem_aviso`); a linha da passagem
    // guarda só `cliente_avisado = false`, sem motivo — o `porque` não é do CHECK.
    avisoAoLead: { avisado: false, porque: 'opcao_audio_sem_aviso' },
    log: opts.log,
  });
}
