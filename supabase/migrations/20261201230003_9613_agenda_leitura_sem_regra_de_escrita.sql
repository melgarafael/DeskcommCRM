-- manifest: **A leitura das 3 tabelas da AGENDA deixa de pagar a regra de ESCRITA (#5422, fatia 3).** `calendar_appointments_write`, `calendar_event_types_write` e `calendar_availability_exceptions_write` não declaram `for`, logo são `for all` — e `for all` vale também para SELECT: somadas por OR com a policy de leitura, todo `select` da agenda avaliava `fn_role_at_least(organization_id, ...)` (em `calendar_appointments`, também `fn_can_view_appointment`/`fn_colegas_podem_mexer_na_agenda`), `security definer` que não se expande e depende da COLUNA — UMA CHAMADA POR LINHA — antes do filtro da tela. Mesmo molde da 0553, da 9602 e da 9612: a MESMA expressão de escrita vira três policies (`_insert`, `_write` como `update`, `_delete`) e as chamadas sem coluna viram `(select …)` (InitPlan, uma vez por consulta), preservando o conserto da 9517 em `calendar_availability_exceptions_write`. Alcance provado igual por comparação de expressão sobre o mesmo universo (7 papéis × 2 organizações × 4 comandos): escrita ⊆ leitura nas 3. Gate: `tests/invariants/agenda-leitura-nao-avalia-a-regra-de-escrita.test.ts` (contagem de chamadas ao helper, não relógio).

-- 9613: a leitura das tabelas da agenda não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia
-- `fn_role_at_least(organization_id, ...)` por LINHA da organização antes do
-- primeiro filtro da tela. É o mesmo defeito que a 0553 consertou em
-- `catalog_products_write`, que a 9602 consertou nas 11 tabelas de IA e que a
-- 9612 consertou nas 5 de campanha.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado: as tabelas do DOMÍNIO de agenda (prefixo `calendar_`)
-- cuja policy de escrita cita `fn_role_at_least` sem declarar `for` — as caras
-- por linha. São exatamente 3, e todas entram: calendar_appointments,
-- calendar_event_types e calendar_availability_exceptions.
-- `calendar_locations` fica de fora porque a policy dela já é `for insert`
-- (não é `for all`, não paga nada na leitura); `calendar_connections` e
-- `calendar_connection_calendars` também, por já serem por comando. Nenhuma
-- ficou de fora por invariante congelado: as cercas que citam essas policies
-- por NOME são `platform-admin-full-so-escreve.test.ts` (exige `_write` e
-- `fn_is_platform_admin_full`), `rls-auth-uid-uma-vez-por-consulta.test.ts`
-- (exige `(select auth.uid())` em `calendar_availability_exceptions_write`) e
-- `agenda-rls.test.ts` (comportamento) — as três preservadas: `_write` continua
-- existindo (agora como UPDATE) e as expressões são as MESMAS, com as
-- subconsultas da 9517.
-- Fora desta fatia: as 37 tabelas restantes da #5422 (financeiro, CRM,
-- contatos, organizações...), listadas no corpo do PR.
--
-- ─── Por que o alcance não muda ──────────────────────────────────────────────
--
-- Hoje a leitura de calendar_event_types e calendar_availability_exceptions é
-- o OR de DUAS policies:
--   leitura:  organization_id in (select fn_user_org_ids()) or fn_is_platform_admin()
--   escrita:  fn_is_platform_admin_full()
--             or (organization_id in (select fn_user_org_ids()) and <papel>)
-- O primeiro termo da escrita CONTÉM o da leitura (`_full` implica a pura: mesma
-- tabela, `scope = 'full'` é subconjunto dos não revogados), logo escrita ⊆
-- leitura. Em calendar_appointments a leitura é
--   fn_can_view_appointment(org, owner) or (org in fn_user_org_ids() and colegas)
-- e a escrita é
--   _full or (org in fn_user_org_ids() and role >= agent
--             and (role >= manager or fn_can_view_appointment(...) or colegas))
-- — cada um dos três termos internos já implica um dos termos da leitura
-- (manager e admin veem tudo em `fn_can_view_appointment`), então também ali a
-- escrita está contida. Retirar a escrita do SELECT não tira linha de ninguém.
-- As três policies novas carregam a expressão da antiga sem alteração — só muda
-- o COMANDO a que ela se aplica.
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`.
-- Espelho: bloco idêntico no `supabase/baseline.sql`, logo depois do bloco da 9612.

-- calendar_appointments (leitura: fn_can_view_appointment OR colegas)
drop policy if exists calendar_appointments_write on public.calendar_appointments;
create policy calendar_appointments_write on public.calendar_appointments
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists calendar_appointments_insert on public.calendar_appointments;
create policy calendar_appointments_insert on public.calendar_appointments
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists calendar_appointments_delete on public.calendar_appointments;
create policy calendar_appointments_delete on public.calendar_appointments
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'agent')
        and (public.fn_role_at_least(organization_id, 'manager')
             or public.fn_can_view_appointment(organization_id, owner_user_id)
             or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

-- calendar_event_types (leitura: organização, ou admin de plataforma)
drop policy if exists calendar_event_types_write on public.calendar_event_types;
create policy calendar_event_types_write on public.calendar_event_types
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists calendar_event_types_insert on public.calendar_event_types;
create policy calendar_event_types_insert on public.calendar_event_types
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists calendar_event_types_delete on public.calendar_event_types;
create policy calendar_event_types_delete on public.calendar_event_types
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

-- calendar_availability_exceptions (leitura: organização; escrita: dono OU manager).
-- `auth.uid()` fica em subconsulta como a 9517 deixou.
drop policy if exists calendar_availability_exceptions_write on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_write on public.calendar_availability_exceptions
  for update using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists calendar_availability_exceptions_insert on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_insert on public.calendar_availability_exceptions
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );

drop policy if exists calendar_availability_exceptions_delete on public.calendar_availability_exceptions;
create policy calendar_availability_exceptions_delete on public.calendar_availability_exceptions
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid())
             or public.fn_role_at_least(organization_id, 'manager')))
  );
