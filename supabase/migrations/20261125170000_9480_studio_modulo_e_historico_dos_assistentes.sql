-- manifest: Separar o histórico temporário dos assistentes, que pertence ao núcleo, dos espaços persistentes do Studio visual, que nascem somente ao instalar o módulo oficial `studio`; ambos ficam isolados por organização, restritos a manager e com expiração fixa de 24 horas, sem histórico permanente no núcleo.

create table if not exists public.canvas_ai_histories (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  surface text not null check (surface in ('studio','followup','automation')),
  resource_id uuid not null,
  messages jsonb not null default '[]'::jsonb
    check (jsonb_typeof(messages) = 'array' and octet_length(messages::text) <= 1048576),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '1 day'),
  primary key (organization_id, surface, resource_id),
  constraint canvas_ai_histories_fixed_expiry
    check (expires_at = started_at + interval '1 day')
);

create index if not exists canvas_ai_histories_expiry_idx
  on public.canvas_ai_histories(expires_at);

alter table public.canvas_ai_histories enable row level security;
drop policy if exists canvas_ai_histories_select on public.canvas_ai_histories;
create policy canvas_ai_histories_select on public.canvas_ai_histories
  for select to authenticated
  using (
    expires_at > now()
    and (
      public.fn_is_platform_admin()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
  );
drop policy if exists canvas_ai_histories_delete on public.canvas_ai_histories;
create policy canvas_ai_histories_delete on public.canvas_ai_histories
  for delete to authenticated
  using (
    public.fn_is_platform_admin_full()
    or (organization_id in (select public.fn_user_org_ids())
        and public.fn_role_at_least(organization_id, 'manager'))
  );
revoke all on public.canvas_ai_histories from public, anon, authenticated;
grant select, delete on public.canvas_ai_histories to authenticated;
grant all on public.canvas_ai_histories to service_role;

create or replace function public.fn_salvar_historico_canvas(
  p_organization_id uuid,
  p_surface text,
  p_resource_id uuid,
  p_messages jsonb
) returns timestamptz
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  prazo timestamptz;
  recurso_existe boolean := false;
begin
  if p_organization_id is null or p_resource_id is null
     or p_surface not in ('studio','followup','automation')
     or jsonb_typeof(p_messages) <> 'array'
     or octet_length(p_messages::text) > 1048576
     or not public.fn_role_at_least(p_organization_id, 'manager')
     or p_organization_id not in (select public.fn_user_org_ids()) then
    raise insufficient_privilege;
  end if;

  if p_surface = 'studio' then
    if to_regclass('public.studio_spaces') is not null then
      execute 'select exists(select 1 from public.studio_spaces where id=$1 and organization_id=$2)'
        into recurso_existe using p_resource_id, p_organization_id;
    end if;
  elsif p_surface = 'followup' then
    select exists(
      select 1 from public.followup_flow_pointers
       where id = p_resource_id and organization_id = p_organization_id and surface <> 'atendimento'
    ) into recurso_existe;
  else
    select exists(
      select 1 from public.automation_rules
       where id = p_resource_id and organization_id = p_organization_id
    ) into recurso_existe;
  end if;

  if not recurso_existe then
    raise exception 'Recurso indisponível' using errcode = 'P0002';
  end if;

  insert into public.canvas_ai_histories(organization_id, surface, resource_id, messages)
    values (p_organization_id, p_surface, p_resource_id, p_messages)
    on conflict (organization_id, surface, resource_id) do update set
      messages = excluded.messages,
      started_at = case when canvas_ai_histories.expires_at <= now()
        then excluded.started_at else canvas_ai_histories.started_at end,
      expires_at = case when canvas_ai_histories.expires_at <= now()
        then excluded.expires_at else canvas_ai_histories.expires_at end
    returning expires_at into prazo;
  return prazo;
end;
$f$;
revoke execute on function public.fn_salvar_historico_canvas(uuid,text,uuid,jsonb)
  from public, anon;
grant execute on function public.fn_salvar_historico_canvas(uuid,text,uuid,jsonb)
  to authenticated;

create or replace function public.fn_limpar_historico_do_espaco()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  delete from public.canvas_ai_histories
   where organization_id = old.organization_id
     and surface = 'studio'
     and resource_id = old.id;
  return old;
end;
$f$;
revoke execute on function public.fn_limpar_historico_do_espaco()
  from public, anon, authenticated;
grant execute on function public.fn_limpar_historico_do_espaco() to service_role;

create or replace function public.fn_studio_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  create table if not exists public.studio_spaces (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    name text not null check (char_length(name) between 1 and 140),
    graph jsonb not null default '{"nodes":[],"edges":[]}'::jsonb,
    viewport jsonb not null default '{"x":0,"y":0,"zoom":1}'::jsonb,
    connection_style text not null default 'angular'
      check (connection_style in ('angular','suave','fluida')),
    created_by uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint studio_spaces_graph_object check (jsonb_typeof(graph) = 'object'),
    constraint studio_spaces_viewport_object check (jsonb_typeof(viewport) = 'object'),
    constraint studio_spaces_graph_limit check (octet_length(graph::text) <= 262144)
  );
  create index if not exists studio_spaces_org_updated_idx
    on public.studio_spaces(organization_id, updated_at desc);

  alter table public.studio_spaces enable row level security;
  drop policy if exists tenant_isolation_studio_spaces_all on public.studio_spaces;
  drop policy if exists studio_spaces_select on public.studio_spaces;
  create policy studio_spaces_select
    on public.studio_spaces
    for select to authenticated
    using (
      public.fn_is_platform_admin()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists studio_spaces_write on public.studio_spaces;
  create policy studio_spaces_write
    on public.studio_spaces
    for all to authenticated
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  revoke all on public.studio_spaces from public, anon, authenticated;
  grant select, insert, update, delete on public.studio_spaces to authenticated;
  grant all on public.studio_spaces to service_role;

  drop trigger if exists limpar_historico_do_espaco on public.studio_spaces;
  create trigger limpar_historico_do_espaco
    after delete on public.studio_spaces
    for each row execute function public.fn_limpar_historico_do_espaco();

  perform public.fn_proteger_modulo_provisionado();
end;
$f$;
revoke execute on function public.fn_studio_provisionar() from public, anon, authenticated;
grant execute on function public.fn_studio_provisionar() to service_role;
