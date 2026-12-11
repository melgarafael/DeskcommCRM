-- manifest: Retém o chat de cada editor por 24 horas e confere a versão do rascunho na transação de publicação.

create or replace function public.fn_studio_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $provisionar$
begin
  -- O módulo usa o documento de configuração existente. A operação fica
  -- disponível somente após instalar o módulo pelo catálogo nativo.
  execute $ddl$
    create or replace function public.fn_studio_configurar_empresa(
      p_organization_id uuid, p_enabled boolean
    ) returns boolean
    language sql
    security invoker
    set search_path = public, pg_temp
    as $configurar$
      update public.organizations o
      set settings = jsonb_set(
        coalesce(o.settings, '{}'::jsonb),
        '{assistente_do_crm}',
        (case when jsonb_typeof(o.settings->'assistente_do_crm') = 'object'
              then o.settings->'assistente_do_crm' else '{}'::jsonb end)
          || jsonb_build_object('enabled', p_enabled)
      )
      where o.id = p_organization_id and p_enabled is not null
        and (o.settings is null or jsonb_typeof(o.settings) = 'object')
        and exists (
          select 1 from public.modulos_instalados where modulo = 'studio' and estado = 'ativo'
        )
      returning (o.settings #> '{assistente_do_crm,enabled}') = 'true'::jsonb;
    $configurar$;
  $ddl$;
  revoke all on function public.fn_studio_configurar_empresa(uuid, boolean) from public, anon, authenticated;
  grant execute on function public.fn_studio_configurar_empresa(uuid, boolean) to service_role;
  execute $editores$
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

-- Somente as rotas autorizadas chamam esta operação. ON CONFLICT serializa duas abas
-- e incorpora só o novo par de mensagens. Atualizar uma conversa não prorroga o prazo.
create or replace function public.fn_anexar_conversa_editor(
  p_org uuid, p_user uuid, p_surface text, p_id uuid, p_pergunta text, p_resposta text
) returns timestamptz language sql security invoker set search_path = public, pg_temp as $$
  insert into public.canvas_ai_histories as h (organization_id, user_id, surface, resource_id, messages, expires_at)
  values (p_org, p_user, p_surface, p_id, jsonb_build_array(
    jsonb_build_object('role','user','content',left(p_pergunta,1500)),
    jsonb_build_object('role','assistant','content',left(p_resposta,2000))
  ), now() + interval '24 hours')
  on conflict (organization_id, user_id, surface, resource_id) do update set
    messages = case when h.expires_at <= now() then excluded.messages else (
      select jsonb_agg(m order by i) from (
        select m,i from jsonb_array_elements(h.messages || excluded.messages) with ordinality as t(m,i)
        order by i desc limit 12
      ) ultimas
    ) end,
    expires_at = case when h.expires_at <= now() then excluded.expires_at else h.expires_at end
  returning expires_at;
$$;
revoke execute on function public.fn_anexar_conversa_editor(uuid,uuid,text,uuid,text,text) from public, anon, authenticated;
grant execute on function public.fn_anexar_conversa_editor(uuid,uuid,text,uuid,text,text) to service_role;

-- A comparação acontece sob a mesma trava que protege a publicação nativa.
create or replace function public.fn_publicar_rascunho_conferido(
  p_org uuid, p_pointer uuid, p_graph jsonb, p_created_by uuid, p_versao timestamptz
) returns uuid language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  versao timestamptz;
begin
  select updated_at into versao from public.followup_flow_pointers
    where organization_id = p_org and id = p_pointer for update;
  if not found then raise exception 'pointer_not_found'; end if;
  if versao is distinct from p_versao then raise exception 'draft_conflict'; end if;
  return public.fn_publish_followup_flow_version(p_org, p_pointer, p_graph, p_created_by);
end;
$$;
revoke execute on function public.fn_publicar_rascunho_conferido(uuid,uuid,jsonb,uuid,timestamptz) from public, anon, authenticated;
grant execute on function public.fn_publicar_rascunho_conferido(uuid,uuid,jsonb,uuid,timestamptz) to service_role;
  $editores$;
  notify pgrst, 'reload schema';
end;
$provisionar$;
revoke all on function public.fn_studio_provisionar() from public, anon, authenticated;
grant execute on function public.fn_studio_provisionar() to service_role;

-- Atualização de instalações que já têm o módulo.
do $atualizar$
begin
  if exists (select 1 from public.modulos_instalados where modulo = 'studio') then
    perform public.fn_studio_provisionar();
  end if;
end;
$atualizar$;
