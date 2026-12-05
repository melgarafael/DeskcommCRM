-- manifest: `conversation.archived` entra em `fn_event_log_e_registro` — a ação de automação que arquiva a conversa de quem foi dado como perdido (#5619) emite esse tipo de evento-fato, e sem ele na lista o rastro nasce `pending` e morre `pending` (issue #753).
--
-- ─── O DEFEITO ─────────────────────────────────────────────────────────────
--
-- A ação `archive_conversation` (#5619) arquiva a conversa pelo caminho do
-- botão (`fn_service_status`) e grava o rastro no `event_log` com
-- `status = 'done'` no mesmo statement — é fato consumado, não há handler a
-- drenar (mesmo critério de `agent.operator_turn` e `voice_call.ended`).
--
-- O tipo, porém, não estava em `fn_event_log_e_registro`. O insert da ação
-- fecha a própria linha, então ESTA emissão nasce `done`; mas a lista é a
-- régua do banco para qualquer emissão futura do mesmo tipo (`emit_event`,
-- `fn_log_event`, insert sem status explícito), e o teste que a mantém
-- exaustiva aponta o tipo como órfão enquanto ele não estiver declarado.
-- Deixar fora era apostar que nenhum outro caminho jamais emitirá o tipo — a
-- mesma aposta que a 0239 nasceu para desfazer.
--
-- ─── O CONSERTO ────────────────────────────────────────────────────────────
--
-- `create or replace` da função com o tipo acrescentado no grupo "canal e
-- conversa", ordem alfabética. Corpo idêntico à última definição (9383): a
-- única diferença é a linha `'conversation.archived'`. Nada de backfill — as
-- linhas já gravadas nasceram `done` (o insert da ação passa o status), e
-- reescrever o passado não muda desfecho nenhum.
--
-- Idempotente e re-aplicável. Apêndice com o mesmo texto no `baseline.sql`
-- (edição no lugar do bloco único, mesmo desenho da 0417 e da 0534), porque o
-- kit self-host aplica SÓ o baseline.
create or replace function public.fn_event_log_e_registro(p_event_type text)
returns boolean
language sql
immutable
set search_path to 'public', 'pg_temp'
as $$
  select p_event_type = any (array[
    -- IA e agente
    'ai.responded',
    'ai_agent.created',
    'ai_agent.published',
    'ai_agent.run_completed',
    'ai_agent.run_failed',
    'ai_agent.run_started',
    -- agente (harness) — o motor registra quando não há negócio para pendurar
    'agent.activity_unrouted',
    -- canal e conversa
    'channel_session.status_changed',
    'conversation.archived',
    'conversation.claimed',
    'conversation.closed',
    'conversation.transferred',
    'whatsapp.chat_id_not_recognized',
    'whatsapp.conversation_mark_failed',
    -- contato, lead, organização e plataforma
    -- ('lead.reopened' saiu na 0534 e 'lead.updated' na 9383: ganharam consumidor)
    'contact.anonymized',
    'contact.created',
    'contact.deleted',
    'contact.updated',
    'crm.activity_write_failed',
    'incident.resolved',
    'lead.bulk_assigned',
    'lead.bulk_deleted',
    'lead.bulk_tagged',
    'lead.risk_backlog_seeded',
    'org.updated',
    'tenant.onboarded',
    'tenant.reactivated',
    'tenant.suspended',
    'user.profile_updated',
    -- mensagem ('message.failed' saiu aqui na 0417: ele ganhou consumidor)
    'message.outbound',
    'message.sending',
    'message.sent',
    -- LGPD
    'lgpd.export_delivered',
    'lgpd.export_generated',
    'lgpd.redact_applied',
    'lgpd.redact_failed'
  ]::text[]);
$$;

-- Mesma ACL da 0239 (create or replace preserva os grants; repetir deixa o
-- arquivo autocontido para quem lê só esta migration).
revoke all on function public.fn_event_log_e_registro(text) from public, anon;
grant execute on function public.fn_event_log_e_registro(text) to authenticated, service_role;
