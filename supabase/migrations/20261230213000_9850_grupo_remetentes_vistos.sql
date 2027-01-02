-- manifest: **Menu de menção em grupo passa a ler o nome de perfil mais recente de todos os participantes de uma vez.** Adiciona a função `fn_grupo_remetentes_vistos` (`SECURITY INVOKER`, `DISTINCT ON` por LID ordenado por `sent_at DESC`) para o menu `@` do compositor rotular grupos grandes sem o teto de 10 pessoas das menções por mensagem (#7250).
--
-- Idempotente: `create or replace function` + `revoke`/`grant`.
-- Espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon.

create or replace function public.fn_grupo_remetentes_vistos(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_desde timestamptz
)
returns table (
  lid text,
  group_sender jsonb
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select distinct on (m.metadata->'group_sender'->>'lid')
    m.metadata->'group_sender'->>'lid' as lid,
    m.metadata->'group_sender' as group_sender
  from public.messages m
  where m.organization_id = p_organization_id
    and m.conversation_id = p_conversation_id
    and m.direction = 'inbound'
    and m.sent_at >= p_desde
    and m.metadata ? 'group_sender'
    and nullif(m.metadata->'group_sender'->>'lid', '') is not null
  order by m.metadata->'group_sender'->>'lid', m.sent_at desc;
$$;

revoke execute on function public.fn_grupo_remetentes_vistos(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.fn_grupo_remetentes_vistos(uuid, uuid, timestamptz) to authenticated, service_role;
