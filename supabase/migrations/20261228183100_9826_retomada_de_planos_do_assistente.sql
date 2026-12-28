-- manifest: Permite retomar planos por pessoa sem perder os mapas e as conversas do Studio.


create or replace function public.fn_studio_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp
as $f$
begin
  create table if not exists public.canvas_ai_histories (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    surface text not null check (surface in ('followup','automation')),
    resource_id uuid not null,
    messages jsonb not null check (jsonb_typeof(messages) = 'array' and jsonb_array_length(messages) <= 12),
    expires_at timestamptz not null,
    primary key (organization_id, user_id, surface, resource_id)
  );
  alter table public.canvas_ai_histories enable row level security;
  revoke all on public.canvas_ai_histories from public, anon, authenticated;
  grant all on public.canvas_ai_histories to service_role;
  create index if not exists canvas_ai_histories_expiry_idx on public.canvas_ai_histories(expires_at);
  -- Mesmo que um grant futuro seja ampliado, o histórico continua privativo da rota.
  drop policy if exists conversa_privada on public.canvas_ai_histories;
  create policy conversa_privada
    on public.canvas_ai_histories as restrictive for all to authenticated
    using (false) with check (false);

  create table if not exists public.studio_spaces (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    created_by uuid references auth.users(id) on delete set null,
    name text not null check (char_length(btrim(name)) between 1 and 140),
    graph jsonb not null check (jsonb_typeof(graph) = 'object'),
    viewport jsonb not null check (jsonb_typeof(viewport) = 'object'),
    connection_style text not null check (connection_style in ('angular','suave','fluida')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create unique index if not exists studio_spaces_org_id_idx on public.studio_spaces(organization_id, id);
  create index if not exists studio_spaces_recent_idx on public.studio_spaces(organization_id, updated_at desc);
  alter table public.studio_spaces enable row level security;
  revoke all on public.studio_spaces from public, anon, authenticated;
  grant all on public.studio_spaces to service_role;
  drop policy if exists espaco_pela_rota on public.studio_spaces;
  -- O atualizador até a v1.63.0 lê cada linha como uma regra obrigatória (ver #1906).
  create policy espaco_pela_rota
    on public.studio_spaces as restrictive for all to authenticated
    using (false) with check (false);

  alter table public.canvas_ai_histories drop constraint if exists canvas_ai_histories_surface_check;
  alter table public.canvas_ai_histories add constraint canvas_ai_histories_surface_check
    check (surface in ('followup','automation','studio'));
  -- A FK vale apenas para o Studio. Bloqueia conversas órfãs mesmo se uma resposta
  -- chegar depois da exclusão do espaço. Não afeta os outros dois editores.
  alter table public.canvas_ai_histories add column if not exists studio_space_id uuid
    generated always as (case when surface = 'studio' then resource_id end) stored;
  alter table public.canvas_ai_histories drop constraint if exists canvas_ai_histories_studio_fk;
  alter table public.canvas_ai_histories add constraint canvas_ai_histories_studio_fk
    foreign key (organization_id,studio_space_id) references public.studio_spaces(organization_id,id) on delete cascade;

  create table if not exists public.assistant_plan_progress (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    plan_id uuid not null,
    plan jsonb not null check (jsonb_typeof(plan) = 'object'),
    state text not null check (state in ('ready','checking','cancelled','done')),
    expires_at timestamptz not null default (now() + interval '7 days'),
    primary key (organization_id, user_id, plan_id)
  );
  alter table public.assistant_plan_progress enable row level security;
  revoke all on public.assistant_plan_progress from public, anon, authenticated;
  grant all on public.assistant_plan_progress to service_role;
  drop policy if exists progresso_privado on public.assistant_plan_progress;
  create policy progresso_privado on public.assistant_plan_progress
    as restrictive for all to authenticated using (false) with check (false);
  create index if not exists assistant_plan_progress_expiry_idx on public.assistant_plan_progress(expires_at);
  perform public.fn_proteger_modulo_provisionado();
end;
$f$;
revoke execute on function public.fn_studio_provisionar() from public, anon, authenticated;
grant execute on function public.fn_studio_provisionar() to service_role;

-- Atualização de instalações que já têm o módulo.
do $atualizar$
begin
  if exists (select 1 from public.modulos_instalados where modulo = 'studio') then
    perform public.fn_studio_provisionar();
  end if;
end;
$atualizar$;

notify pgrst, 'reload schema';
