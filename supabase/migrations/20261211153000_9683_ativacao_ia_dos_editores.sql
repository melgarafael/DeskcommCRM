-- manifest: Instalar a operação de ativação da IA dos editores no módulo studio, com opt-in por empresa e atualização atômica das configurações.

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
  notify pgrst, 'reload schema';
end;
$provisionar$;
revoke all on function public.fn_studio_provisionar() from public, anon, authenticated;
grant execute on function public.fn_studio_provisionar() to service_role;
