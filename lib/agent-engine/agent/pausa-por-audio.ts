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

import { performHumanHandoff } from './human-handoff';

/**
 * Áudio do cliente ainda sem resposta nossa. O corte pela última passagem evita
 * que o MESMO áudio pause de novo depois de "Devolver ao automático".
 */
export async function temAudioSemResposta(
  db: pg.Pool,
  organizationId: string,
  conversationId: string,
): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from messages m
      where m.organization_id = $1 and m.conversation_id = $2
        and m.direction = 'inbound' and m.type = 'audio'
        and m.created_at > coalesce((select max(o.created_at) from messages o
              where o.organization_id = $1 and o.conversation_id = $2
                and o.direction = 'outbound' and o.status <> 'failed'), '-infinity')
        and m.created_at > coalesce((select max(p.criado_em) from passagens_de_atendimento p
              where p.organization_id = $1 and p.conversation_id = $2), '-infinity')
      limit 1`,
    [organizationId, conversationId],
  );
  return rows.length > 0;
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
    // não omitido — a Central registra que o cliente não foi avisado e por quê.
    avisoAoLead: { avisado: false, porque: 'opcao_audio_sem_aviso' },
    log: opts.log,
  });
}
