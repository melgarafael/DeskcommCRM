-- manifest: O caso técnico usa a mesma restrição administrativa do aviso associado.

alter table public.agent_cases add column if not exists somente_admin boolean not null default false;

create or replace function public.fn_publico_do_caso_tecnico()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  new.somente_admin := public.fn_caso_de_falha_tecnica(new.source, new.title) and exists (
    select 1 from public.organizations o where o.id = new.organization_id
      and o.settings #> '{crm,casos_tecnicos_para_equipe}' = 'true'::jsonb
  );
  return new;
end;
$$;

revoke execute on function public.fn_publico_do_caso_tecnico() from public, anon, authenticated, service_role;

drop trigger if exists trg_publico_do_caso_tecnico on public.agent_cases;
create trigger trg_publico_do_caso_tecnico
  before insert or update of organization_id, source, title, somente_admin on public.agent_cases
  for each row execute function public.fn_publico_do_caso_tecnico();

update public.agent_cases c set somente_admin = true
where not c.somente_admin and public.fn_caso_de_falha_tecnica(c.source, c.title)
  and exists (select 1 from public.organizations o where o.id = c.organization_id
    and o.settings #> '{crm,casos_tecnicos_para_equipe}' = 'true'::jsonb);

drop policy if exists caso_tecnico_apenas_admin on public.agent_cases;
create policy caso_tecnico_apenas_admin on public.agent_cases as restrictive for select to authenticated using (
  not somente_admin or exists (
    select 1 from public.user_organizations u
    where u.organization_id = agent_cases.organization_id and u.user_id = (select auth.uid())
      and u.role = 'admin' and u.accepted_at is not null and u.revoked_at is null
  )
);

drop policy if exists evento_de_caso_tecnico_apenas_admin on public.agent_case_events;
create policy evento_de_caso_tecnico_apenas_admin on public.agent_case_events as restrictive for select to authenticated using (
  exists(select 1 from public.agent_cases c where c.organization_id = agent_case_events.organization_id and c.id = agent_case_events.case_id)
);
