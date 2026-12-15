-- manifest: **A leitura das 5 tabelas FINANCEIRAS deixa de pagar a regra de ESCRITA (#5422, fatia 5).** `financial_accounts`, `payment_methods`, `account_plans`, `financial_entries` e `recurring_entries` declaram a escrita sem `for`, logo `for all` — e `for all` vale também para SELECT: somada por OR com a policy de leitura, a regra de escrita entrava no qual de TODA leitura, e quem lê de FORA da organização pagava `fn_is_platform_admin_full()` — `security definer`, dependente da COLUNA, UMA CHAMADA POR LINHA — para devolver zero linhas. Mesmo molde da 0553, da 9602, da 9612, da 9613 e da 9614: a MESMA expressão de escrita vira três policies (`_insert` com o WITH CHECK, `_write` como `update` com USING+WITH CHECK, `_delete` com o USING). Alcance provado igual por comparação de expressão sobre o mesmo universo (7 papéis × 2 organizações × 4 comandos): escrita ⊆ leitura nas 5, e o alcance de INSERT/UPDATE/DELETE é idêntico comando a comando. Gate: `tests/invariants/financeiro-leitura-nao-avalia-a-regra-de-escrita.test.ts` (contagem de chamadas ao helper, não relógio: 0 com o conserto, 300 com a `for all` de volta).

-- 9615: a leitura do domínio financeiro não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia o helper de
-- escrita por LINHA da organização antes do primeiro filtro da tela. É o mesmo
-- defeito que a 0553 consertou em `catalog_products_write`, que a 9602
-- consertou nas 11 tabelas de IA, que a 9612 consertou nas 5 de campanha, que
-- a 9613 consertou nas 3 da agenda e que a 9614 consertou na ficha do cliente
-- e no tenant.
--
-- Aqui o helper caro é `fn_is_platform_admin_full()`, que está no USING da
-- escrita e é `security definer`, dependente da COLUNA: uma chamada por linha.
-- O `fn_role_at_least(organization_id, ...)` da escrita vive só no WITH CHECK,
-- que o SELECT não avalia.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado do domínio (financeiro): as tabelas do CAIXA e da
-- CLASSIFICAÇÃO do dinheiro — as que a fatia 4 deixou de fora por serem outro
-- recorte — e cuja policy de escrita não declara `for`. São exatamente 5:
--   financial_accounts   (onde o dinheiro fica)
--   payment_methods      (como o cliente paga)
--   account_plans        (a classificação contábil)
--   financial_entries    (o lançamento do caixa)
--   recurring_entries    (o molde da recorrência)
-- Ficam de fora, com motivo:
--   * `orders` — é PEDIDO de vitrine (nuvemshop/loja), não caixa; entra na
--     fatia de pedidos/catálogo, junto de `nuvemshop_products`;
--   * `crm_proposal_items` e `proposal_templates` — proposta comercial é CRM,
--     não caixa;
--   * as demais 21 tabelas da #5422 — outros domínios (administração do
--     tenant, CRM, catálogo, voz, mensagens), listadas no corpo do PR.
-- Nenhuma ficou de fora por invariante congelado: as cercas que citam estas
-- policies por NOME continuam satisfeitas — `platform-admin-full-so-escreve`
-- (a lista `FATIA_2` inclui `tenant_isolation_recurring_entries_write`, que
-- segue existindo, agora como UPDATE, com `_full` e sem a função pura) e
-- `poder-de-plataforma-pede-o-codigo-nas-escritas` (as três policies de cada
-- tabela repetem a expressão de plataforma). `cobranca-exclusao-com-assinatura-viva`
-- e `carteira-do-cliente` são de `organizations`/assinatura, não destas 5.
--
-- ─── Por que o alcance não muda ──────────────────────────────────────────────
--
-- Estas 5 policies de escrita eram ASSIMÉTRICAS: o USING era mais largo que o
-- WITH CHECK.
--   USING      = organization_id in (select fn_user_org_ids()) or fn_is_platform_admin_full()
--   WITH CHECK = fn_is_platform_admin_full() or (organization_id in (select fn_user_org_ids())
--                                               and fn_role_at_least(organization_id, papel))
-- e `papel` é 'agent' em `financial_entries` e 'manager' nas outras quatro.
-- Num `for all`, o comando decide com:
--   INSERT -> WITH CHECK        (o USING não se aplica)
--   UPDATE -> USING e WITH CHECK
--   DELETE -> USING
-- A separação reproduz EXATAMENTE isso: `_insert` leva o WITH CHECK, `_write`
-- (UPDATE) leva USING + WITH CHECK e `_delete` leva o USING. Nenhum comando
-- ganha nem perde expressão.
-- A leitura não se toca: continua `organization_id in (fn_user_org_ids()) or
-- fn_is_platform_admin()`. Tirar a escrita do SELECT não tira linha de quem já
-- lia, porque `fn_is_platform_admin_full()` implica a pura (scope='full',
-- revogado nulo, é subconjunto dos não revogados) — logo o termo que sai do OR
-- da leitura nunca decidia sozinho. Escrita ⊆ leitura nas 5.
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`.
-- Espelho: bloco idêntico no `supabase/baseline.sql`, no apêndice, junto da 9614.

-- financial_accounts (contas onde o dinheiro fica; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full',
-- e INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists tenant_isolation_financial_accounts_write on public.financial_accounts;
create policy tenant_isolation_financial_accounts_write on public.financial_accounts
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_financial_accounts_insert on public.financial_accounts;
create policy tenant_isolation_financial_accounts_insert on public.financial_accounts
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_financial_accounts_delete on public.financial_accounts;
create policy tenant_isolation_financial_accounts_delete on public.financial_accounts
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

-- payment_methods (formas de pagamento; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full',
-- e INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists tenant_isolation_payment_methods_write on public.payment_methods;
create policy tenant_isolation_payment_methods_write on public.payment_methods
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_payment_methods_insert on public.payment_methods;
create policy tenant_isolation_payment_methods_insert on public.payment_methods
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_payment_methods_delete on public.payment_methods;
create policy tenant_isolation_payment_methods_delete on public.payment_methods
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

-- account_plans (classificação contábil do lançamento; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full',
-- e INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists tenant_isolation_account_plans_write on public.account_plans;
create policy tenant_isolation_account_plans_write on public.account_plans
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_account_plans_insert on public.account_plans;
create policy tenant_isolation_account_plans_insert on public.account_plans
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_account_plans_delete on public.account_plans;
create policy tenant_isolation_account_plans_delete on public.account_plans
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

-- financial_entries (o lançamento do caixa; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full',
-- e INSERT/UPDATE exigem papel 'agent' no WITH CHECK)
drop policy if exists tenant_isolation_financial_entries_write on public.financial_entries;
create policy tenant_isolation_financial_entries_write on public.financial_entries
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
  );

drop policy if exists tenant_isolation_financial_entries_insert on public.financial_entries;
create policy tenant_isolation_financial_entries_insert on public.financial_entries
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
  );

drop policy if exists tenant_isolation_financial_entries_delete on public.financial_entries;
create policy tenant_isolation_financial_entries_delete on public.financial_entries
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );

-- recurring_entries (o molde da recorrência; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full',
-- e INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists tenant_isolation_recurring_entries_write on public.recurring_entries;
create policy tenant_isolation_recurring_entries_write on public.recurring_entries
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_recurring_entries_insert on public.recurring_entries;
create policy tenant_isolation_recurring_entries_insert on public.recurring_entries
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_isolation_recurring_entries_delete on public.recurring_entries;
create policy tenant_isolation_recurring_entries_delete on public.recurring_entries
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or (select public.fn_is_platform_admin_full())
  );
