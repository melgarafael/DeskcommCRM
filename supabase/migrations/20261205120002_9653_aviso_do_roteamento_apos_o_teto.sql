-- #3916 — O AVISO DO ROTEAMENTO DIZ O QUE ACONTECE DEPOIS DO TETO.
-- manifest: corpo de `fn_routing_unassigned_notice` deixa de prometer
-- retentativa eterna ("A distribuição continuará tentando") e passa a dizer
-- que a conversa ficou na fila esperando alguém — que é o que o worker faz
-- desde que `max_retries` virou teto de PARADA.
--
-- A função é a única coisa deste conserto que mora no banco: o laço em si é
-- `lib/routing/decide.ts` + `lib/routing/worker.ts`. O aviso nasce aqui e vai
-- direto para a Central da equipe (`agent_inbox_items`), então sem esta troca
-- a tela continuaria anunciando a retentativa que deixou de existir.
--
-- Idempotente (`create or replace`); o mesmo bloco está em `supabase/baseline.sql`.

create or replace function public.fn_routing_unassigned_notice(p_org uuid,p_conversation uuid,p_reason text)
returns void language plpgsql security definer set search_path=public as $$
begin
 if not exists(select 1 from public.conversations where organization_id=p_org and id=p_conversation and assigned_to_user_id is null
  and status in('open','pending','claimed','ai_handling')) then return;end if;
 insert into public.agent_inbox_items(organization_id,kind,severity,title,body,ref_kind,ref_id)
 values(p_org,'routing_unassigned','warn','Uma conversa aguarda um responsável',
  case when p_reason='invalid_channel' then 'Confira o canal de origem desta conversa nas Conexões.'
   else 'Confira os responsáveis do canal em Configurações → Atendimento e a disponibilidade da equipe. A conversa fica na fila esperando alguém.' end,
  'conversation',p_conversation)
 on conflict(organization_id,ref_id,kind) where kind='routing_unassigned'
 do update set status='open',body=excluded.body;
end;
$$;
revoke all on function public.fn_routing_unassigned_notice(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_routing_unassigned_notice(uuid,uuid,text) to service_role;
