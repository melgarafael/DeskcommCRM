-- manifest: Salvar a fila de entrada de um número (9513) passa a levá-la também às conversas ABERTAS e SEM fila daquele número, na mesma transação. Antes ela só valia para conversa nova ou reaberta, e no modo "próprias + setor" a conversa aberta sem dono e sem fila ficava invisível ao atendente do setor até alguém atribuí-la. Conversa com fila (transferência, IA, pessoa) e conversa encerrada não mudam. A resposta ganha `conversas_na_fila`. Gate: tests/invariants/setor-de-entrada-do-canal.test.ts.
create or replace function public.fn_set_channel_routing_with_sector(
  p_org uuid, p_channel uuid, p_users uuid[], p_mode text,
  p_default_assignee uuid, p_sector uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  -- Definir a fila de entrada do número é gesto de admin (ADR-0008, "Quem
  -- pode o quê"). As demais guardas (suporte de escrita, MFA, canal e membros
  -- da organização) são as de fn_set_channel_routing, chamada logo abaixo.
  if auth.uid() is null
     or not (public.fn_role_at_least(p_org, 'admin') or public.fn_is_platform_admin_full()) then
    raise exception 'routing_forbidden' using errcode = '42501';
  end if;

  result := public.fn_set_channel_routing(
    p_org, p_channel, p_users, false, p_mode, p_default_assignee
  );

  if p_sector is not null then
    if not exists (
      select 1 from public.attendant_sectors
       where organization_id = p_org and id = p_sector
    ) then
      raise exception 'routing_invalid_sector' using errcode = '22023';
    end if;
    -- Fila sem atendente ativo não recebe a entrada do número (ADR-0008,
    -- risco "Fila sem membro"): toda conversa nova ficaria parada nela.
    if not exists (
      select 1 from public.attendant_sector_members m
        join public.user_organizations u
          on u.organization_id = m.organization_id and u.user_id = m.user_id
       where m.organization_id = p_org and m.sector_id = p_sector
         and u.revoked_at is null and u.role in ('agent', 'manager', 'admin')
    ) then
      raise exception 'routing_sector_without_members' using errcode = '22023';
    end if;
  end if;

  update public.channel_routing_policies
     set sector_id = p_sector
   where organization_id = p_org and channel_session_id = p_channel;

  -- 9592: a fila de entrada vale também para as conversas JÁ ABERTAS do número
  -- que estão sem fila. Sem isto, salvar o setor só alcançava a conversa que
  -- nascesse depois — e, no modo "próprias + setor", a aberta sem dono e sem
  -- fila fica invisível ao atendente do setor até alguém atribuí-la. Só as SEM
  -- fila: transferência, escolha da IA ou de pessoa não são sobrescritas.
  -- Trocar a fila de um número também não mexe nas que já estão em outra.
  if p_sector is not null then
    with alcancadas as (
      update public.conversations c
         set sector_id = p_sector
       where c.organization_id = p_org
         and c.channel_session_id = p_channel
         and c.sector_id is null
         and c.status not in ('closed', 'resolved', 'archived')
      returning 1
    )
    select result || jsonb_build_object('conversas_na_fila', count(*)) into result from alcancadas;
  end if;

  return result || jsonb_build_object('sector_id', p_sector);
end;
$$;

revoke all on function public.fn_set_channel_routing_with_sector(uuid, uuid, uuid[], text, uuid, uuid) from public, anon;
grant execute on function public.fn_set_channel_routing_with_sector(uuid, uuid, uuid[], text, uuid, uuid) to authenticated;
