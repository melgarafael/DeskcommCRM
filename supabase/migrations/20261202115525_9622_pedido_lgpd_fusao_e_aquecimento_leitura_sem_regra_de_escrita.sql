-- manifest: **O pedido, o pedido de titular, a fila de fusão e o aquecimento de canal leem sem pagar a regra de escrita (#5422).** Nas quatro tabelas a policy `for all` somava, por OR, `fn_is_platform_admin_full()` — `security definer` avaliada uma vez por LINHA — a toda leitura; ela vira três policies por comando (`*_write` no update com o mesmo USING/WITH CHECK, mais `*_insert` e `*_delete`), e a leitura fica só com a policy de SELECT que já existia, porque o USING da `for all` era subconjunto dela em toda linha e todo papel. Nenhuma decisão de acesso muda; some o custo da função na leitura. Idempotente; espelho no apêndice do `baseline.sql`.
-- 9622: o pedido, o pedido de titular, a fila de fusão e o aquecimento de canal
--       deixam de pagar a regra de escrita na leitura
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. A leitura destas
-- quatro tabelas tinha a policy de SELECT somada, por OR, com a `for all` — e a
-- `for all` cita `fn_is_platform_admin_full()`, `security definer` avaliada uma
-- vez por LINHA. Quem lê de fora da organização pagava a regra de escrita para
-- devolver zero linhas.
--
-- ─── A medição desta base (origin/main @ 6ae8201, baseline aplicado) ─────────
--
-- 104 tabelas de `public` têm policy para ALL. Em `orders`, `lgpd_requests`,
-- `merge_queue` e `channel_session_warmup` a leitura NÃO depende da `for all`:
-- as quatro já têm policy de SELECT própria, e o USING da `for all` é
-- SUBCONJUNTO dela, porque `fn_is_platform_admin_full()` exige `scope = 'full'`
-- e `fn_is_platform_admin()` aceita qualquer platform admin vivo. Logo
-- `select OR all` e `select` decidem igual em toda linha e todo papel — a
-- leitura preservada é a policy de SELECT existente, que fica intocada.
-- Criar uma policy de leitura nova com o texto da `for all` reintroduziria o
-- `_full` na leitura e a sonda de contagem não iria a zero.
--
-- ─── O que muda ─────────────────────────────────────────────────────────────
--
-- A MESMA expressão de escrita vira três policies, com a divisão que o `for all`
-- fazia: INSERT decide pelo WITH CHECK, UPDATE por USING **e** WITH CHECK,
-- DELETE pelo USING. O nome `*_write` fica no UPDATE, que é o nome que as
-- cercas conferem.

-- (orders: o pedido; leitura: organização ou admin de plataforma; escrita: o mesmo com poder `_full`)
drop policy if exists orders_tenant_write on public.orders;
create policy orders_tenant_write on public.orders
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists orders_tenant_insert on public.orders;
create policy orders_tenant_insert on public.orders
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists orders_tenant_delete on public.orders;
create policy orders_tenant_delete on public.orders
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

-- (lgpd_requests: o pedido de titular; leitura: admin de plataforma ou admin da organização; escrita: o mesmo com poder `_full`)
drop policy if exists lgpd_requests_admin_write on public.lgpd_requests;
create policy lgpd_requests_admin_write on public.lgpd_requests
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists lgpd_requests_admin_insert on public.lgpd_requests;
create policy lgpd_requests_admin_insert on public.lgpd_requests
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists lgpd_requests_admin_delete on public.lgpd_requests;
create policy lgpd_requests_admin_delete on public.lgpd_requests
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

-- (merge_queue: a fila de fusão; leitura: admin de plataforma ou gestor da organização; escrita: o mesmo com poder `_full`)
drop policy if exists merge_queue_manager_write on public.merge_queue;
create policy merge_queue_manager_write on public.merge_queue
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists merge_queue_manager_insert on public.merge_queue;
create policy merge_queue_manager_insert on public.merge_queue
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists merge_queue_manager_delete on public.merge_queue;
create policy merge_queue_manager_delete on public.merge_queue
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (channel_session_warmup: o aquecimento do canal; leitura: organização ou admin de plataforma; escrita: o mesmo com poder `_full`)
drop policy if exists warmup_tenant_isolation_write on public.channel_session_warmup;
create policy warmup_tenant_isolation_write on public.channel_session_warmup
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists warmup_tenant_isolation_insert on public.channel_session_warmup;
create policy warmup_tenant_isolation_insert on public.channel_session_warmup
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists warmup_tenant_isolation_delete on public.channel_session_warmup;
create policy warmup_tenant_isolation_delete on public.channel_session_warmup
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );