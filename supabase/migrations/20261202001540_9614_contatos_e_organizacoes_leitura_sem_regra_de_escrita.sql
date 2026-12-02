-- manifest: **A leitura das tabelas de CONTATOS e da ORGANIZAÇÃO deixa de pagar a regra de ESCRITA (#5422, fatia 4).** `contact_phones`, `contact_identities`, `team_invites`, `contacts` e `organizations` declaram a escrita sem `for`, logo `for all` — e `for all` vale também para SELECT: somada por OR com a policy de leitura, a regra de escrita entrava no qual de TODA leitura, e quem lê de FORA da organização pagava `fn_role_at_least(organization_id, 'agent'|'admin')` ou `fn_is_platform_admin_full()` — `security definer` que não se expande e depende da COLUNA, UMA CHAMADA POR LINHA — para devolver zero linhas. Mesmo molde da 0553, da 9602, da 9612 e da 9613: a MESMA expressão de escrita vira três policies (`_insert`, `_write` como `update`, `_delete`). Alcance provado igual por comparação de expressão sobre o mesmo universo (7 papéis × 2 organizações × 4 comandos): escrita ⊆ leitura nas 5. Gate: `tests/invariants/contatos-leitura-nao-avalia-a-regra-de-escrita.test.ts` (contagem de chamadas ao helper, não relógio: 0 com o conserto, 300 com a `for all` de volta).

-- 9614: a leitura dos contatos e da organização não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia o helper de
-- escrita por LINHA da organização antes do primeiro filtro da tela. É o mesmo
-- defeito que a 0553 consertou em `catalog_products_write`, que a 9602
-- consertou nas 11 tabelas de IA, que a 9612 consertou nas 5 de campanha e que
-- a 9613 consertou nas 3 da agenda.
--
-- Nas duas de contato o helper caro é `fn_role_at_least(organization_id,
-- 'agent')`, que está no USING da escrita; nas três restantes é
-- `fn_is_platform_admin_full()`, também `security definer` e também por linha.
-- Nuance medida no gate: onde a escrita é `leitura AND papel` (as duas de
-- contato), o planner ABSORVE `A OR (A AND B)` como `A` e o papel já não rodava;
-- onde é `leitura OR _full` (`contacts`/`organizations`) e onde a leitura pede
-- MENOS que a escrita (`team_invites`), o termo é pago por linha de verdade — é
-- nesses que a sonda de contagem mede 0 → 300.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado: as tabelas que guardam a FICHA do cliente e o TENANT em
-- que ela vive, e cuja policy de escrita não declara `for` — as que pagam a
-- regra de escrita em toda leitura. São exatamente 5, e todas entram:
--   contacts, contact_phones, contact_identities   (a ficha)
--   organizations                                  (o tenant)
--   team_invites                                   (quem entra no tenant)
-- Ficam de fora, com motivo:
--   * `user_organizations` — as três policies já são por comando
--     (`user_orgs_select/insert/update/delete`), não pagam nada na leitura;
--   * `account_plans`, `financial_accounts`, `payment_methods`,
--     `financial_entries`, `recurring_entries` — são do domínio FINANCEIRO,
--     fatia seguinte (mesmo defeito, outro recorte);
--   * `org_guardrail_layers`, `org_voice_calls`, `api_tokens`,
--     `tenant_integrations`, `webhook_sources` — administração do tenant, não a
--     ficha; ficam para as fatias de administração/CRM.
-- Nenhuma ficou de fora por invariante congelado: as cercas que citam estas
-- policies por NOME continuam satisfeitas — `platform-admin-full-so-escreve`
-- (exige `_full` na escrita de `team_invites`), `poder-de-plataforma-pede-o-
-- codigo-nas-escritas` (UPDATE em `organizations` e INSERT em `contacts` pelo
-- ramo de plataforma), `cobranca-exclusao-com-assinatura-viva` (DELETE em
-- `organizations`), `carteira-do-cliente` e `org-suspensa` (comportamento). Em
-- todas, `_write` continua existindo (agora como UPDATE), a expressão é a MESMA
-- e o INSERT/DELETE nascem com a expressão que antes valia para os quatro
-- comandos.
-- Fora desta fatia: as 30 tabelas restantes da #5422 (financeiro, CRM,
-- administração, catálogo, pedidos, voz...), listadas no corpo do PR.
--
-- ─── Por que o alcance não muda ──────────────────────────────────────────────
--
-- Em `contact_phones` e `contact_identities` a leitura é
--   organization_id in (select fn_user_org_ids())
-- e a escrita ACRESCENTA um termo a essa mesma expressão
--   organization_id in (select fn_user_org_ids()) and fn_role_at_least(org,'agent')
-- logo escrita ⊆ leitura. Em `contacts` a leitura é
--   org in (select fn_user_org_ids()) or fn_is_platform_admin()
-- e a escrita troca a segunda ponta por `fn_is_platform_admin_full()`, que
-- implica a pura (scope='full' é subconjunto dos não revogados) — contida. Em
-- `team_invites` a leitura exige `manager` e a escrita `admin` (admin implica
-- manager), mais a mesma troca pura→`_full`. Em `organizations` a leitura é
-- `id in (select fn_user_org_ids()) or fn_is_platform_admin()` e a escrita é só
-- `fn_is_platform_admin_full()`, contida pelo segundo termo.
-- Retirar a escrita do SELECT não tira linha de quem já lia: o OR da leitura
-- nunca era o termo que decidia sozinho.
-- As três policies novas carregam a expressão da antiga sem alteração — só muda
-- o COMANDO a que ela se aplica.
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`.
-- Espelho: bloco idêntico no `supabase/baseline.sql`, no apêndice, junto da 0752.

-- contact_phones (leitura: organização; escrita: a partir de `agent`)
drop policy if exists tenant_isolation_contact_phones_write on public.contact_phones;
create policy tenant_isolation_contact_phones_write on public.contact_phones
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists tenant_isolation_contact_phones_insert on public.contact_phones;
create policy tenant_isolation_contact_phones_insert on public.contact_phones
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists tenant_isolation_contact_phones_delete on public.contact_phones;
create policy tenant_isolation_contact_phones_delete on public.contact_phones
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

-- contact_identities (leitura: organização; escrita: a partir de `agent`)
drop policy if exists tenant_isolation_contact_identities_write on public.contact_identities;
create policy tenant_isolation_contact_identities_write on public.contact_identities
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists tenant_isolation_contact_identities_insert on public.contact_identities;
create policy tenant_isolation_contact_identities_insert on public.contact_identities
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists tenant_isolation_contact_identities_delete on public.contact_identities;
create policy tenant_isolation_contact_identities_delete on public.contact_identities
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

-- contacts (leitura: organização, ou admin de plataforma; escrita: o mesmo, com scope='full')
drop policy if exists tenant_isolation_contacts_write on public.contacts;
create policy tenant_isolation_contacts_write on public.contacts
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_contacts_insert on public.contacts;
create policy tenant_isolation_contacts_insert on public.contacts
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_contacts_delete on public.contacts;
create policy tenant_isolation_contacts_delete on public.contacts
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

-- organizations (leitura: a própria organização, ou admin de plataforma; escrita: só platform admin `full`)
-- `_write` fica com o UPDATE, que é o nome que os invariantes de plataforma conferem.
drop policy if exists orgs_write_platform_admin on public.organizations;
create policy orgs_write_platform_admin on public.organizations
  for update using (
    (select public.fn_is_platform_admin_full())
  ) with check (
    (select public.fn_is_platform_admin_full())
  );

drop policy if exists orgs_insert on public.organizations;
create policy orgs_insert on public.organizations
  for insert with check (
    (select public.fn_is_platform_admin_full())
  );

drop policy if exists orgs_delete on public.organizations;
create policy orgs_delete on public.organizations
  for delete using (
    (select public.fn_is_platform_admin_full())
  );

-- team_invites (leitura: manager+; escrita: admin+, ou platform admin `full`)
drop policy if exists team_invites_write on public.team_invites;
create policy team_invites_write on public.team_invites
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists team_invites_insert on public.team_invites;
create policy team_invites_insert on public.team_invites
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists team_invites_delete on public.team_invites;
create policy team_invites_delete on public.team_invites
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'admin'))
  );
