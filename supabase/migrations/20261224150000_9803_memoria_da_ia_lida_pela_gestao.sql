-- manifest: **A memória da IA é lida pela gestão.** `org_memory_entries`, `org_memory_pointers` e `org_memory_versions` são lidas pela sessão de `manager` para cima, o papel da tela e das rotas; o motor lê pelo servidor.
--
-- A tela Memória da IA e as rotas dela pedem `manager`; a leitura pela sessão segue o mesmo
-- papel. O motor e as rotas de escrita usam o cliente de serviço. Restritiva: a policy
-- `tenant_isolation_*_all` continua decidindo a organização.
do $memoria_da_gestao$
declare
  v_tabela text;
begin
  foreach v_tabela in array array['org_memory_entries', 'org_memory_pointers', 'org_memory_versions'] loop
    execute format('drop policy if exists papel_da_rota_select on public.%I', v_tabela);
    execute format('create policy papel_da_rota_select on public.%I as restrictive for select to authenticated using (public.fn_role_at_least(organization_id, ''manager'') or (select public.fn_is_platform_admin()))', v_tabela);
  end loop;
end
$memoria_da_gestao$;

notify pgrst, 'reload schema';
