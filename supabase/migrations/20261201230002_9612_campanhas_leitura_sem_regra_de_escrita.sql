-- manifest: **A leitura das 5 tabelas de CAMPANHA deixa de pagar a regra de ESCRITA (#5422, fatia 2).** As `campaigns_write`, `campaign_recipients_write`, `campaign_templates_write`, `campaign_suppressions_write` e `campaign_channel_sessions_write` eram `for all`, e `for all` vale também para SELECT: somadas por OR com a policy de leitura, todo `select` de campanha avaliava `fn_role_at_least(organization_id, 'manager')` — `security definer` que não se expande e depende da COLUNA, logo UMA CHAMADA POR LINHA — antes do filtro da tela. Mesmo molde da 0553 e da 9602: a MESMA expressão de escrita vira três policies (`_insert`, `_write` como `update`, `_delete`) e a chamada sem coluna vira `(select …)` (InitPlan, uma vez por consulta). Alcance provado igual por comparação de expressão sobre o mesmo universo (7 papéis × 2 organizações × 4 comandos): a escrita está CONTIDA na leitura nas 5 (`papel e organização` ⊆ `organização`; `_full` ⊆ `fn_is_platform_admin()`). Gate: `tests/invariants/campanhas-leitura-nao-avalia-a-regra-de-escrita.test.ts` (contagem de chamadas ao helper, não relógio).

-- 9612: a leitura das tabelas de campanha não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia
-- `fn_role_at_least(organization_id, 'manager')` por LINHA da organização antes
-- do primeiro filtro da tela. É o mesmo defeito que a 0553 consertou em
-- `catalog_products_write` e que a 9602 consertou nas 11 tabelas de IA.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado: as tabelas do DOMÍNIO de campanha (prefixo `campaign`)
-- cuja policy de escrita cita `fn_role_at_least` — as caras por linha. São
-- exatamente 5, e todas entram: campaigns, campaign_recipients,
-- campaign_templates, campaign_suppressions, campaign_channel_sessions.
-- Nenhuma ficou de fora por invariante congelado: a única cerca que cita essas
-- policies por NOME é `platform-admin-full-so-escreve.test.ts` (fatia 2 da
-- 0533), que exige o nome `_write` e a função `fn_is_platform_admin_full` —
-- ambos preservados (`_write` continua existindo, agora como UPDATE).
-- Fora desta fatia: as 40 tabelas restantes da #5422 (financeiro, agenda, CRM,
-- contatos, organizações...), listadas no corpo do PR.
--
-- ─── Por que o alcance não muda ──────────────────────────────────────────────
--
-- Hoje a leitura de cada uma é o OR de DUAS policies:
--   leitura:  organization_id in (select fn_user_org_ids())  [or fn_is_platform_admin()]
--   escrita:  fn_is_platform_admin_full()
--             or (organization_id in (select fn_user_org_ids()) and fn_role_at_least(...,'manager'))
-- O primeiro termo da escrita CONTÉM o da leitura, e `_full` implica a
-- `fn_is_platform_admin()` pura (mesma tabela, `scope = 'full'` é subconjunto
-- dos não revogados). Logo escrita ⊆ leitura nas 5, e retirar a escrita do
-- SELECT não tira linha nenhuma de ninguém. As três policies novas carregam a
-- regra da antiga; a única mudança de forma é `fn_is_platform_admin_full()`,
-- que não lê coluna e passa a `(select …)`, avaliada uma vez por consulta.
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`.
-- Espelho: bloco idêntico no `supabase/baseline.sql`, logo depois do apêndice da 9602.

drop policy if exists campaigns_write on public.campaigns;
create policy campaigns_write on public.campaigns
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

drop policy if exists campaigns_insert on public.campaigns;
create policy campaigns_insert on public.campaigns
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaigns_delete on public.campaigns;
create policy campaigns_delete on public.campaigns
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_recipients_write on public.campaign_recipients;
create policy campaign_recipients_write on public.campaign_recipients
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

drop policy if exists campaign_recipients_insert on public.campaign_recipients;
create policy campaign_recipients_insert on public.campaign_recipients
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_recipients_delete on public.campaign_recipients;
create policy campaign_recipients_delete on public.campaign_recipients
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_templates_write on public.campaign_templates;
create policy campaign_templates_write on public.campaign_templates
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

drop policy if exists campaign_templates_insert on public.campaign_templates;
create policy campaign_templates_insert on public.campaign_templates
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_templates_delete on public.campaign_templates;
create policy campaign_templates_delete on public.campaign_templates
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_suppressions_write on public.campaign_suppressions;
create policy campaign_suppressions_write on public.campaign_suppressions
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

drop policy if exists campaign_suppressions_insert on public.campaign_suppressions;
create policy campaign_suppressions_insert on public.campaign_suppressions
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_suppressions_delete on public.campaign_suppressions;
create policy campaign_suppressions_delete on public.campaign_suppressions
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_channel_sessions_write on public.campaign_channel_sessions;
create policy campaign_channel_sessions_write on public.campaign_channel_sessions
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

drop policy if exists campaign_channel_sessions_insert on public.campaign_channel_sessions;
create policy campaign_channel_sessions_insert on public.campaign_channel_sessions
  for insert with check (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists campaign_channel_sessions_delete on public.campaign_channel_sessions;
create policy campaign_channel_sessions_delete on public.campaign_channel_sessions
  for delete using (
    (select public.fn_is_platform_admin_full())
    or ((organization_id in (select public.fn_user_org_ids()))
        and public.fn_role_at_least(organization_id, 'manager'))
  );
