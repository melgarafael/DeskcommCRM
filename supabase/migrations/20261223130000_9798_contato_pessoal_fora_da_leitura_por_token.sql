-- manifest: **Contato pessoal fica fora do que o token de integração lê.** Campo calculado `contato_pessoal` em `crm_proposals` (contato da proposta ou do negócio), `crm_tasks` (contato da tarefa, do negócio ou da demanda), `demandas`, `followup_enrollments`, `cron_jobs` e `crm_lead_activities` (contato da atividade ou do negócio), executável só por `service_role`: o servidor filtra por ele as leituras feitas por token.
--
-- Campos calculados do PostgREST, no molde da 9765: linha sem contato é false, para continuar
-- aparecendo. Quem lê é só o servidor, pelo cliente do token (lib/supabase/sem-pessoal.ts) e pela
-- guarda por endereço (lib/api/recurso-pessoal.ts). `security invoker`: o servidor já enxerga as
-- tabelas, e a sessão não executa.

-- A proposta é pessoal pelo contato dela ou pelo do negócio.
create or replace function public.contato_pessoal(p public.crm_proposals)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (
    select 1 from public.contacts k
     where k.organization_id = p.organization_id and k.is_personal
       and k.id in (
         p.contact_id,
         (select l.contact_id from public.crm_leads l
           where l.id = p.lead_id and l.organization_id = p.organization_id)))
$$;

-- A tarefa é pessoal pelo contato dela, pelo do negócio ou pelo da demanda.
create or replace function public.contato_pessoal(t public.crm_tasks)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (
    select 1 from public.contacts k
     where k.organization_id = t.organization_id and k.is_personal
       and k.id in (
         t.contact_id,
         (select l.contact_id from public.crm_leads l
           where l.id = t.lead_id and l.organization_id = t.organization_id),
         (select d.contact_id from public.demandas d
           where d.id = t.demanda_id and d.organization_id = t.organization_id)))
$$;

create or replace function public.contato_pessoal(d public.demandas)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (select 1 from public.contacts k
                  where k.id = d.contact_id and k.organization_id = d.organization_id and k.is_personal)
$$;

create or replace function public.contato_pessoal(e public.followup_enrollments)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (select 1 from public.contacts k
                  where k.id = e.contact_id and k.organization_id = e.organization_id and k.is_personal)
$$;

create or replace function public.contato_pessoal(j public.cron_jobs)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (select 1 from public.contacts k
                  where k.id = j.contact_id and k.organization_id = j.organization_id and k.is_personal)
$$;

-- A atividade é pessoal pelo contato dela ou pelo do negócio.
create or replace function public.contato_pessoal(a public.crm_lead_activities)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (
    select 1 from public.contacts k
     where k.organization_id = a.organization_id and k.is_personal
       and k.id in (
         a.contact_id,
         (select l.contact_id from public.crm_leads l
           where l.id = a.lead_id and l.organization_id = a.organization_id)))
$$;

revoke execute on function public.contato_pessoal(public.crm_proposals) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.crm_proposals) to service_role;
revoke execute on function public.contato_pessoal(public.crm_tasks) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.crm_tasks) to service_role;
revoke execute on function public.contato_pessoal(public.demandas) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.demandas) to service_role;
revoke execute on function public.contato_pessoal(public.followup_enrollments) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.followup_enrollments) to service_role;
revoke execute on function public.contato_pessoal(public.cron_jobs) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.cron_jobs) to service_role;
revoke execute on function public.contato_pessoal(public.crm_lead_activities) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.crm_lead_activities) to service_role;

notify pgrst, 'reload schema';
