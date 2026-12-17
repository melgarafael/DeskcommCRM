-- manifest: Administrador com alcance por áreas (#6239): coluna `user_organizations.alcance` (nula = administrador completo; lista = só ids de NAV_GROUPS, com CHECK) e `fn_user_alcance_in_org(p_org)` para `requireRole("admin", { area })` responder 403 `forbidden_area`. Aditiva e idempotente, sem backfill.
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
