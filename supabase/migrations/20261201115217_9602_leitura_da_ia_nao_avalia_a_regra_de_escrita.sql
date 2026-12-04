-- manifest: **A leitura das 11 tabelas de IA deixa de pagar a regra de ESCRITA (#5422, fatia 1).** As `tenant_isolation_ai_*_write` eram `for all`, e `for all` vale também para SELECT: o Postgres soma as permissivas por OR, então todo `select` nessas tabelas avaliava `fn_role_at_least(organization_id, 'admin'|'manager')` — `security definer`, que não se expande na consulta e depende da coluna, logo UMA CHAMADA POR LINHA — antes de qualquer filtro da tela. É o mesmo defeito que a 0553 consertou em `catalog_products_write`. O conserto é o molde dela: a MESMA expressão de escrita vira três policies (`_insert`, `_write` como `update`, `_delete`), então SELECT deixa de avaliá-la; as chamadas sem coluna viram `(select …)` (InitPlan, uma vez por consulta). Alcance provado igual, não por leitura: nas 11 o `USING` da escrita está CONTIDO no da leitura (`ids and papel` ⊆ `ids`; `_full` ⊆ `fn_is_platform_admin()`), então nenhuma linha que hoje é visível some — e o conjunto de linhas por comando é idêntico porque cada policy nova carrega a expressão da antiga sem alteração. Gate: `tests/invariants/ia-leitura-nao-avalia-a-regra-de-escrita.test.ts` (tabela-verdade de alcance por papel, plano da leitura e CONTAGEM de chamadas ao helper, não relógio).

-- 9602: a leitura das tabelas de IA não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia
-- `fn_role_at_least(organization_id, '<papel>')` por LINHA da organização —
-- `security definer` de 4 ms (→ `fn_user_role_in_org` → `fn_support_context`).
-- O `ilike` da tela, que não é leakproof, fica DEPOIS da RLS: o custo é pago
-- sobre a tabela inteira antes do primeiro filtro.
--
-- ─── A fatia, e o critério dela ─────────────────────────────────────────────
--
-- Das 56 tabelas do padrão (#5422), 40 têm `fn_role_at_least` na escrita — as
-- caras por linha. Esta fatia pega o DOMÍNIO de IA: as 12 `ai_*` desse
-- conjunto, menos `ai_agent_version_channels`, cuja policy está presa em
-- `cmd = 'ALL'` por um invariante congelado (`vinculo-do-agente-ao-numero`), e
-- invariante existente não se edita. Ficam DENTRO: ai_agents, ai_agent_versions,
-- ai_budgets, ai_chunks, ai_faq_items, ai_knowledge_sources, ai_knowledge_versions,
-- ai_provider_credentials, ai_purpose_bindings, ai_router_members, ai_routers.
-- Ficam FORA desta fatia: as 5 `ai_*` sem helper na escrita e as 45 restantes
-- (campanhas, financeiro, agenda, CRM, contatos, organizações...), listadas no
-- corpo do PR.
--
-- ─── Por que o alcance não muda ─────────────────────────────────────────────
--
-- Hoje a leitura de cada uma dessas tabelas é o OR de DUAS policies:
--   leitura:  organization_id in (select fn_user_org_ids())  [or fn_is_platform_admin()]
--   escrita:  (organization_id in (select fn_user_org_ids()) and fn_role_at_least(...))
--             [or fn_is_platform_admin_full()]
-- O primeiro termo da escrita CONTÉM o da leitura, e `_full` implica a
-- `fn_is_platform_admin()` pura (mesma tabela, `scope = 'full'` é subconjunto
-- dos não revogados). Logo escrita ⊆ leitura nas 11, e retirar a escrita do
-- SELECT não tira linha nenhuma de ninguém. Nas 4 em que a leitura NÃO cita a
-- função pura (ai_agent_versions, ai_faq_items, ai_provider_credentials,
-- ai_purpose_bindings, ai_router_members, ai_routers), a escrita também não
-- tem ramo de plataforma — a contenção é `ids and papel` ⊆ `ids`, direta.
--
-- Idempotente: `drop policy if exists` antes de cada `create policy`.
-- Espelho: bloco idêntico no `supabase/baseline.sql`, junto do apêndice da 0752.

drop policy if exists tenant_isolation_ai_agents_write on public.ai_agents;
create policy tenant_isolation_ai_agents_write on public.ai_agents
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agents_insert on public.ai_agents;
create policy tenant_isolation_ai_agents_insert on public.ai_agents
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agents_delete on public.ai_agents;
create policy tenant_isolation_ai_agents_delete on public.ai_agents
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_agent_versions_write on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_write on public.ai_agent_versions
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_versions_insert on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_insert on public.ai_agent_versions
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_versions_delete on public.ai_agent_versions;
create policy tenant_isolation_ai_agent_versions_delete on public.ai_agent_versions
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_budgets_write on public.ai_budgets;
create policy tenant_isolation_ai_budgets_write on public.ai_budgets
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_budgets_insert on public.ai_budgets;
create policy tenant_isolation_ai_budgets_insert on public.ai_budgets
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_budgets_delete on public.ai_budgets;
create policy tenant_isolation_ai_budgets_delete on public.ai_budgets
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_write on public.ai_chunks;
create policy tenant_isolation_ai_chunks_write on public.ai_chunks
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_insert on public.ai_chunks;
create policy tenant_isolation_ai_chunks_insert on public.ai_chunks
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_chunks_delete on public.ai_chunks;
create policy tenant_isolation_ai_chunks_delete on public.ai_chunks
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_faq_items_write on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_write on public.ai_faq_items
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_faq_items_insert on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_insert on public.ai_faq_items
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_faq_items_delete on public.ai_faq_items;
create policy tenant_isolation_ai_faq_items_delete on public.ai_faq_items
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_write on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_write on public.ai_knowledge_sources
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_insert on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_insert on public.ai_knowledge_sources
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_knowledge_sources_delete on public.ai_knowledge_sources;
create policy tenant_isolation_ai_knowledge_sources_delete on public.ai_knowledge_sources
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_write on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_write on public.ai_knowledge_versions
  for update using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  ) with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_insert on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_insert on public.ai_knowledge_versions
  for insert with check (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_kbv_delete on public.ai_knowledge_versions;
create policy tenant_isolation_ai_kbv_delete on public.ai_knowledge_versions
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin'))
    or (select public.fn_is_platform_admin_full())
  );

drop policy if exists tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_write on public.ai_provider_credentials
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_provider_credentials_insert on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_insert on public.ai_provider_credentials
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_provider_credentials_delete on public.ai_provider_credentials;
create policy tenant_isolation_ai_provider_credentials_delete on public.ai_provider_credentials
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_write on public.ai_purpose_bindings
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_insert on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_insert on public.ai_purpose_bindings
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_purpose_bindings_delete on public.ai_purpose_bindings;
create policy tenant_isolation_ai_purpose_bindings_delete on public.ai_purpose_bindings
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_write on public.ai_router_members;
create policy tenant_isolation_ai_router_members_write on public.ai_router_members
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_insert on public.ai_router_members;
create policy tenant_isolation_ai_router_members_insert on public.ai_router_members
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_router_members_delete on public.ai_router_members;
create policy tenant_isolation_ai_router_members_delete on public.ai_router_members
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_write on public.ai_routers;
create policy tenant_isolation_ai_routers_write on public.ai_routers
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_insert on public.ai_routers;
create policy tenant_isolation_ai_routers_insert on public.ai_routers
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_routers_delete on public.ai_routers;
create policy tenant_isolation_ai_routers_delete on public.ai_routers
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );
