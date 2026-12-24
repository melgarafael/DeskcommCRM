-- manifest: Administrador com alcance por áreas (#6239): coluna `user_organizations.alcance` (nula = administrador completo; lista = só ids de NAV_GROUPS, com CHECK), `fn_user_alcance_in_org(p_org)` para `requireRole("admin", { area })` responder 403 `forbidden_area`, e a medida do JWT no banco — `fn_alcanca_area(p_org, p_area)` (conferência de administrador com área declarada; sem área é falha fechada), `fn_role_at_least(org, 'admin')` falha fechada para o administrador com lista e `canais` declarado nas policies/RPCs de `channel_sessions` e roteamento. Aditiva e idempotente, sem backfill.
-- Administrador com alcance por áreas (item 3 da #6103, issue #6239).
--
-- `user_organizations.alcance` responde "quais áreas este administrador
-- alcança". NULL é o administrador completo, igual ao de hoje — é o padrão,
-- então ninguém muda sozinho. Lista é o recorte, e o CHECK só aceita os ids de
-- NAV_GROUPS (`lib/navigation/catalogo.ts`): atendimento, crm, ia, canais,
-- analise, organizacao.
--
-- A recusa mora em `requireRole("admin", { area })` (`lib/auth/require-role.ts`),
-- pela função única `alcancaArea` (`lib/auth/alcance.ts`). A leitura fresca do
-- vínculo é `fn_user_alcance_in_org(p_org)`, no mesmo molde de
-- `fn_user_role_in_org` — o papel e o recorte vêm do banco, nunca do cookie.
-- A sessão também fala direto com o PostgREST: o par no banco é
-- `fn_alcanca_area(p_org, p_area)` (com `p_area` nulo = falha fechada) e
-- `fn_role_at_least(org, 'admin')` recusando o administrador com lista. A
-- área `canais` é a aplicada nesta fatia (policies de `channel_sessions` e
-- RPCs de conexão/roteamento); o resto segue falha fechada até a sua fatia.
-- Aditiva e idempotente; sem backfill (toda linha antiga nasce nula = completa).

alter table public.user_organizations
  add column if not exists alcance text[];

comment on column public.user_organizations.alcance is
  'Áreas do catálogo NAV_GROUPS que este administrador alcança. Nulo = administrador completo (padrão). Só vale para o papel admin.';

do $alcance$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.user_organizations'::regclass
       and conname = 'user_organizations_alcance_check'
  ) then
    alter table public.user_organizations
      add constraint user_organizations_alcance_check
      check (
        alcance is null
        or (
          alcance <@ array['atendimento','crm','ia','canais','analise','organizacao']::text[]
          and array_position(alcance, null) is null
        )
      );
  end if;
end
$alcance$;

create or replace function public.fn_user_alcance_in_org(p_org uuid) returns text[]
    language sql stable security definer
    set search_path = 'public'
    as $$
  select alcance from public.user_organizations
  where user_id = auth.uid() and organization_id = p_org and revoked_at is null
  limit 1;
$$;

revoke execute on function public.fn_user_alcance_in_org(uuid) from public, anon;
grant execute on function public.fn_user_alcance_in_org(uuid) to authenticated, service_role;


-- ===========================================================================
-- A MEDIDA DO JWT (issue #6239, item 3 "Banco"): a falha fechada também no
-- banco. A sessão fala direto com o PostgREST, então a recusa de
-- `requireRole` sozinha não cobre policy nem RPC.
--
-- `fn_alcanca_area(p_org, p_area)` é a conferência de administrador COM área
-- declarada (substitui `fn_role_at_least(org, 'admin')` onde a área é
-- conhecida): passa o administrador completo (`alcance` nulo) e o
-- administrador com limites que tem a área na lista; `p_area` nulo é a
-- conferência de administrador SEM área declarada e recusa o administrador
-- com limites (o mesmo desenho da API). Quem não é administrador nunca
-- passa. O acompanhamento do suporte `access_mode = 'full'` continua
-- completo (sem vínculo com alcance, lê nulo).
-- ===========================================================================
create or replace function public.fn_alcanca_area(p_org uuid, p_area text default null) returns boolean
    language sql stable security definer
    set search_path = 'public'
    as $$
  select public.fn_user_role_in_org(p_org) = 'admin'
     and (
       public.fn_user_alcance_in_org(p_org) is null
       or (p_area is not null and p_area = any(public.fn_user_alcance_in_org(p_org)))
     );
$$;

revoke execute on function public.fn_alcanca_area(uuid, text) from public, anon;
grant execute on function public.fn_alcanca_area(uuid, text) to authenticated, service_role;

-- `fn_role_at_least(org, 'admin')` É a conferência de administrador sem área
-- declarada: vira falha fechada para o administrador com lista, sem precisar
-- tocar as demais policies/RPCs que ainda não dizem a área (ficam só para o
-- administrador completo até a fatia que as declarar). Para
-- 'manager'/'agent'/'viewer' nada muda.
create or replace function public.fn_role_at_least(p_org uuid, p_min text) returns boolean
    language sql stable security definer
    set search_path = 'public'
    as $$
  -- O papel vem resolvido UMA vez por chamada (`papel` materializado): a
  -- consulta original deixava o planejador repetir `fn_user_role_in_org` por
  -- linha de `levels` (medido: 4 avaliações). A regra nova do administrador
  -- com lista (falha fechada) segue junto, com o mesmo resultado.
  with papel as materialized (
    select public.fn_user_role_in_org(p_org) as atual
  ),
  levels(role, lvl) as (
    values ('viewer',1),('agent',2),('manager',3),('admin',4)
  )
  select coalesce(
    (select user_lvl.lvl >= min_lvl.lvl
     from papel
     join levels user_lvl on user_lvl.role = papel.atual
     join levels min_lvl on min_lvl.role = p_min),
    false
  )
  and (p_min <> 'admin' or public.fn_user_alcance_in_org(p_org) is null);
$$;

-- Área `canais` aplicada no banco: as policies de escrita da conexão do canal
-- passam a exigir a área (a leitura segue sem chamar fn_role_at_least, #3202).
drop policy if exists channel_sessions_tenant_write on public.channel_sessions;
drop policy if exists channel_sessions_tenant_insert on public.channel_sessions;
drop policy if exists channel_sessions_tenant_update on public.channel_sessions;
drop policy if exists channel_sessions_tenant_delete on public.channel_sessions;

create policy channel_sessions_tenant_insert on public.channel_sessions
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_alcanca_area(organization_id, 'canais'))
    or public.fn_is_platform_admin_full()
  );
create policy channel_sessions_tenant_update on public.channel_sessions
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_alcanca_area(organization_id, 'canais'))
    or public.fn_is_platform_admin_full()
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_alcanca_area(organization_id, 'canais'))
    or public.fn_is_platform_admin_full()
  );
create policy channel_sessions_tenant_delete on public.channel_sessions
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_alcanca_area(organization_id, 'canais'))
    or public.fn_is_platform_admin_full()
  );

-- RPCs de canais: a conferência de administrador passa a declarar `canais`.
create or replace function public.fn_reserve_channel_connection(p_org uuid,p_key uuid,p_hash text,p_display_name text default null,p_onboarding boolean default false)
returns jsonb language plpgsql security definer set search_path=public as $$
declare receipt public.channel_connection_requests; channel public.channel_sessions; token uuid:=gen_random_uuid();
begin
 if auth.uid() is null or not public.fn_alcanca_area(p_org, 'canais') or not public.fn_support_write_allowed(p_org)
 then raise exception 'connection_forbidden' using errcode='42501';end if;
 if not public.fn_session_mfa_proven() then raise exception 'connection_mfa_required' using errcode='42501';end if;
 if p_key is null or p_hash is null or length(p_hash)<>64 or length(coalesce(p_display_name,''))>100 then
  raise exception 'connection_invalid_request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,2281));
 delete from public.channel_connection_requests where organization_id=p_org and idempotency_key=p_key
  and state='succeeded' and updated_at<now()-interval '24 hours';
 select * into receipt from public.channel_connection_requests where organization_id=p_org and idempotency_key=p_key for update;
 if found then
  if receipt.request_hash<>p_hash then raise exception 'idempotency_conflict' using errcode='22023';end if;
  if receipt.state='succeeded' then
   select * into channel from public.channel_sessions where organization_id=p_org and id=receipt.channel_session_id;
   return jsonb_build_object('replay',true,'channel',to_jsonb(channel),'receipt_id',receipt.id);
  end if;
  if receipt.state='processing' and receipt.lease_until>now() then
   raise exception 'connection_in_progress' using errcode='55P03';end if;
  select * into channel from public.channel_sessions where organization_id=p_org and id=receipt.channel_session_id for update;
  if not found then raise exception 'connection_reservation_missing' using errcode='P0002';end if;
 else
  if p_onboarding then
   select * into channel from public.channel_sessions where organization_id=p_org and provider='waha'
    and (metadata->>'onboarding'='true' or waha_session_name='org_'||left(p_org::text,8))
    order by created_at limit 1 for update;
  end if;
  if channel.id is null then
   insert into public.channel_sessions(organization_id,waha_session_name,display_name,engine,webhook_path_token,
     webhook_secret_encrypted,status,last_status_change_at,consecutive_health_fails,daily_message_limit,metadata)
   values(p_org,'org_'||left(replace(p_org::text,'-',''),8)||'_'||replace(gen_random_uuid()::text,'-',''),p_display_name,'NOWEB',
     replace(gen_random_uuid()::text,'-',''),'\x00'::bytea,'STARTING',now(),0,250,
     '{"ai_gate":"allowlist","ai_gate_mode":"pre_go_live","ai_test_phone_numbers":[]}'::jsonb
     || case when p_onboarding then '{"onboarding":true}'::jsonb else '{}'::jsonb end) returning * into channel;
  end if;
  if exists(select 1 from public.channel_connection_requests where organization_id=p_org and channel_session_id=channel.id
    and (state='processing' and lease_until>now())) then raise exception 'connection_in_progress' using errcode='55P03';end if;
  insert into public.channel_connection_requests(organization_id,idempotency_key,request_hash,channel_session_id)
   values(p_org,p_key,p_hash,channel.id) returning * into receipt;
 end if;
 if exists(select 1 from public.channel_connection_requests where organization_id=p_org and channel_session_id=channel.id
   and id<>receipt.id and (state='processing' and lease_until>now())) then raise exception 'connection_in_progress' using errcode='55P03';end if;
 update public.channel_connection_requests set state='processing',lease_token=token,lease_until=now()+interval '5 minutes',
  remote_created=false,updated_at=now() where organization_id=p_org and id=receipt.id;
 -- 9036: reviver a linha morta e sem número volta a ocupar a vaga do plano.
 perform public.fn_vaga_ao_reviver_canal(p_org,channel.id);
 update public.channel_sessions set status='STARTING',status_reason='connection_pending',last_status_change_at=now()
  where organization_id=p_org and id=channel.id returning * into channel;
 return jsonb_build_object('replay',false,'channel',to_jsonb(channel),'receipt_id',receipt.id,'lease_token',token);
end;
$$;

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
     or not (public.fn_alcanca_area(p_org, 'canais') or public.fn_is_platform_admin_full()) then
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

  return result || jsonb_build_object('sector_id', p_sector);
end;
$$;

create or replace function public.fn_set_channel_routing(
  p_org uuid,p_channel uuid,p_users uuid[],p_reset boolean default false,
  p_mode text default null,p_default_assignee uuid default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_policy_id uuid; v_mode text; requested_count integer; found_count integer; v_admin boolean;
begin
 if auth.uid() is null or not public.fn_role_at_least(p_org,'manager') or not public.fn_support_write_allowed(p_org)
 then raise exception 'routing_forbidden' using errcode='42501';end if;
 if not public.fn_session_mfa_proven() then raise exception 'routing_mfa_required' using errcode='42501';end if;
 if p_users is null or cardinality(p_users)>1000 or array_position(p_users,null) is not null then
  raise exception 'routing_invalid_members' using errcode='22023';end if;
 if p_mode is not null and p_mode not in('manual','round_robin','load') then
  raise exception 'routing_invalid_mode' using errcode='22023';end if;
 -- Leitores de claim usam SHARE nesta identidade, inclusive na ausência de policy.
 perform 1 from public.channel_sessions where organization_id=p_org and id=p_channel and archived_at is null for update;
 if not found then raise exception 'routing_channel_not_found' using errcode='P0002';end if;
 -- (#5381) Quem reseta decide o ALCANCE do reset: admin apaga a regra inteira;
 -- gestor limpa só o que ele mesmo edita e deixa de pé o que é de admin.
 v_admin := public.fn_alcanca_area(p_org, 'canais') or public.fn_is_platform_admin_full();
 if p_reset then
  if v_admin then
   delete from public.channel_routing_policies where organization_id=p_org and channel_session_id=p_channel;
   v_mode:=null;
  else
   update public.channel_routing_policies
      set distribution_mode=null, default_assignee_user_id=null,
          has_manager_rule=false, updated_at=now()
    where organization_id=p_org and channel_session_id=p_channel
    returning id into v_policy_id;
   if v_policy_id is not null then
    delete from public.channel_routing_responsibles where organization_id=p_org and channel_routing_responsibles.policy_id=v_policy_id;
   end if;
   v_mode:=null;
  end if;
 else
  select count(distinct x) into requested_count from unnest(p_users) x;
  perform 1 from public.user_organizations where organization_id=p_org and user_id=any(p_users)
   and revoked_at is null and role in('agent','manager','admin') order by user_id for share;
  get diagnostics found_count=row_count;
  if found_count<>requested_count then raise exception 'routing_invalid_members' using errcode='22023';end if;
  -- O destino padrão passa pela MESMA régua dos responsáveis: membro ativo.
  if p_default_assignee is not null then
   perform 1 from public.user_organizations where organization_id=p_org and user_id=p_default_assignee
    and revoked_at is null and role in('agent','manager','admin') for share;
   if not found then raise exception 'routing_invalid_members' using errcode='22023';end if;
  end if;
  insert into public.channel_routing_policies(organization_id,channel_session_id,distribution_mode,default_assignee_user_id,has_manager_rule)
   values(p_org,p_channel,p_mode,p_default_assignee,true)
   on conflict(organization_id,channel_session_id) do update set distribution_mode=excluded.distribution_mode,
    default_assignee_user_id=excluded.default_assignee_user_id,has_manager_rule=true,updated_at=now() returning id into v_policy_id;
  delete from public.channel_routing_responsibles where organization_id=p_org and channel_routing_responsibles.policy_id=v_policy_id;
  insert into public.channel_routing_responsibles(organization_id,policy_id,user_id)
   select p_org,v_policy_id,x from(select distinct unnest(p_users) x) users;
  v_mode:=p_mode;
 end if;
 perform public.fn_wake_channel_routing(p_org,p_channel);
 return jsonb_build_object('channel_session_id',p_channel,'policy_id',v_policy_id,
  'mode',case when p_reset then 'legacy_unconfigured' when cardinality(p_users)=0 then 'restricted_empty' else 'restricted' end,
  'user_ids',case when p_reset then '[]'::jsonb else to_jsonb(p_users) end,
  'distribution_mode',to_jsonb(v_mode),
  'has_manager_rule',to_jsonb(case when p_reset then false else true end),
  'default_assignee_user_id',to_jsonb(case when p_reset then null else p_default_assignee end));
end;
$$;
