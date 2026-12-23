-- manifest: **Apagar no FINANCEIRO exige o mesmo papel que escrever.** Em `financial_accounts`, `payment_methods`, `account_plans`, `financial_entries` e `recurring_entries`, a policy `_delete` passa a levar o mesmo `fn_role_at_least` do WITH CHECK da escrita da tabela ('agent' em `financial_entries`, 'manager' nas outras quatro), além da organização e do admin de plataforma com scope='full'. INSERT e UPDATE não mudam; a leitura não muda. Gate: `tests/invariants/financeiro-apagar-exige-o-papel-da-escrita.test.ts` (por tabela × papel, linha semeada e DELETE como `authenticated` com o JWT do papel).

-- 9617: o DELETE das 5 tabelas financeiras segue a régua de papel da escrita
--
-- A regra de papel de cada tabela (quem pode criar e alterar) vive no WITH
-- CHECK da escrita. O DELETE não avalia WITH CHECK — só o USING —, então a
-- policy `_delete` precisa trazer a mesma régua no próprio USING para que
-- apagar siga o que criar e alterar já exigem:
--   financial_entries                                   -> 'agent'
--   financial_accounts, payment_methods, account_plans,
--   recurring_entries                                   -> 'manager'
-- É a mesma régua que a rota de remoção de lançamento já aplica
-- (`requireRole("agent")` em app/api/v1/financeiro/lancamentos/[id]).
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`, num bloco
-- só — o update.sh reaplica o baseline sem ON_ERROR_STOP e em autocommit, e um
-- `create` que falhasse depois do `drop` deixaria a tabela sem policy de DELETE.
-- Espelho: bloco idêntico no apêndice do `supabase/baseline.sql`, logo depois do
-- bloco da 9615.

do $p9617$ begin
drop policy if exists tenant_isolation_financial_accounts_delete on public.financial_accounts;
create policy tenant_isolation_financial_accounts_delete on public.financial_accounts
  for delete using (
    (select public.fn_is_platform_admin_full())
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );
drop policy if exists tenant_isolation_payment_methods_delete on public.payment_methods;
create policy tenant_isolation_payment_methods_delete on public.payment_methods
  for delete using (
    (select public.fn_is_platform_admin_full())
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );
drop policy if exists tenant_isolation_account_plans_delete on public.account_plans;
create policy tenant_isolation_account_plans_delete on public.account_plans
  for delete using (
    (select public.fn_is_platform_admin_full())
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );
drop policy if exists tenant_isolation_financial_entries_delete on public.financial_entries;
create policy tenant_isolation_financial_entries_delete on public.financial_entries
  for delete using (
    (select public.fn_is_platform_admin_full())
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
  );
drop policy if exists tenant_isolation_recurring_entries_delete on public.recurring_entries;
create policy tenant_isolation_recurring_entries_delete on public.recurring_entries
  for delete using (
    (select public.fn_is_platform_admin_full())
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );
end $p9617$;
