-- manifest: **A pessoa do cadastro B2B segue a marca do contato ligado a ela.** Campo calculado `contato_pessoal` em `people`: verdadeiro quando algum contato da mesma organização ligado por `contacts.person_id` está marcado como pessoal. Executável só por `service_role`: o servidor filtra por ele as leituras feitas por token.
--
-- Campo calculado do PostgREST, no molde da 9798: pessoa sem contato ligado é false, para continuar
-- aparecendo. Quem lê é só o servidor (lib/supabase/sem-pessoal.ts e lib/api/recurso-pessoal.ts).

-- A pessoa é pessoal por qualquer contato ligado a ela.
create or replace function public.contato_pessoal(p public.people)
  returns boolean
  language sql
  stable
  security invoker
  set search_path = public
as $$
  select exists (select 1 from public.contacts k
                  where k.person_id = p.id and k.organization_id = p.organization_id and k.is_personal)
$$;

revoke execute on function public.contato_pessoal(public.people) from public, anon, authenticated;
grant  execute on function public.contato_pessoal(public.people) to service_role;

notify pgrst, 'reload schema';
