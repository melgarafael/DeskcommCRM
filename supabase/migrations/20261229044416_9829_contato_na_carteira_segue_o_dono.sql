-- manifest: **Contato na carteira segue o dono da carteira.** Com "Esconder também os contatos de outros vendedores" ligado no modo "Só os seus", `fn_contact_visivel_por_dono` passa a olhar `contacts.carteira_user_id`: o dono da carteira vê a ficha, e contato na carteira de alguém não conta como sem dono. Mesma assinatura e grants; policy inalterada. Gate: `tests/invariants/contatos-do-colega-no-modo-so-os-seus.test.ts`.
--
-- O dono de um contato é o responsável pelo negócio, pela conversa ou pela carteira. A leitura de
-- `contacts` aqui dentro não volta para a policy: a função é `security definer`.
create or replace function public.fn_contact_visivel_por_dono(
  p_organization_id uuid,
  p_contact_id uuid,
  p_created_by_user_id uuid
)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
begin
  -- 0149: definer com a organização por argumento confere quem chamou.
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = p_organization_id
  ) then
    raise exception 'caller_not_authorized_for_org';
  end if;

  return exists (
           select 1 from public.crm_leads l
            where l.organization_id = p_organization_id
              and l.contact_id = p_contact_id
              and l.owner_user_id = (select auth.uid())
         )
      or exists (
           select 1 from public.conversations c
            where c.organization_id = p_organization_id
              and c.contact_id = p_contact_id
              and c.assigned_to_user_id = (select auth.uid())
         )
      or exists (
           select 1 from public.contacts k
            where k.organization_id = p_organization_id
              and k.id = p_contact_id
              and k.carteira_user_id = (select auth.uid())
         )
      or (
           p_created_by_user_id is null
           and not exists (
             select 1 from public.crm_leads l
              where l.organization_id = p_organization_id
                and l.contact_id = p_contact_id
                and l.owner_user_id is not null
           )
           and not exists (
             select 1 from public.conversations c
              where c.organization_id = p_organization_id
                and c.contact_id = p_contact_id
                and c.assigned_to_user_id is not null
           )
           and not exists (
             select 1 from public.contacts k
              where k.organization_id = p_organization_id
                and k.id = p_contact_id
                and k.carteira_user_id is not null
           )
         );
end;
$$;

revoke all on function public.fn_contact_visivel_por_dono(uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_contact_visivel_por_dono(uuid, uuid, uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
