-- manifest: **As dez últimas tabelas da #5422 deixam de pagar a regra de escrita na leitura.** Em `ai_agent_version_channels`, `automation_rules`, `catalog_product_presentations`, `external_db_connections`, `lead_field_proposals`, `message_template_groups`, `message_templates`, `proposal_templates`, `voice_calls` e `voip_trunk_settings` a escrita era uma policy sem `for`, logo `for all` — e `for all` vale também para SELECT. A MESMA expressão de escrita vira três policies por comando (`*_write` no UPDATE com USING+WITH CHECK, mais `*_insert` e `*_delete`), com a mesma divisão que o `for all` fazia. Nas dez a leitura já tem policy de SELECT própria, e o USING da `for all` é SUBCONJUNTO dela em toda linha e todo papel (`_full` implica `fn_is_platform_admin()`; o papel de escrita vem sempre acompanhado da filiação que a leitura exige) — nenhuma policy de leitura nasce, nenhuma é tocada, e `select OR all` ≡ `select`. Nenhuma tabela ganha escrita que não tinha: INSERT, UPDATE e DELETE decidem exatamente como antes, comando a comando. Idempotente; espelho no apêndice do `baseline.sql`.

-- 9667: as DEZ últimas tabelas com policy `for all` viram um comando por policy
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e pode avaliar o helper da
-- escrita por LINHA antes do primeiro filtro da tela. É o mesmo defeito que a
-- 0553 consertou em `catalog_products_write` e que a série da #5422 vem
-- consertando desde a 9602 — esta migration fecha as dez que sobravam.
--
-- ─── A medição desta base (origin/main @ 9cf63e3, `baseline.sql` aplicado) ────
--
-- Parse do `baseline.sql` + `pg_policies` no banco: dez tabelas de `public` com
-- UMA policy viva `ALL`, todas de escrita e todas já com uma policy de SELECT
-- própria ao lado:
--
--   ai_agent_version_channels          tenant_isolation_ai_agent_version_channels_write
--   automation_rules                   automation_rules_manager_write
--   catalog_product_presentations      catalog_product_presentations_write
--   external_db_connections            tenant_isolation_external_db_connections_write
--   lead_field_proposals               tenant_isolation_lead_field_proposals_write
--   message_template_groups            message_template_groups_write
--   message_templates                  message_templates_write
--   proposal_templates                 proposal_templates_write
--   voice_calls                        voice_calls_write
--   voip_trunk_settings                voip_trunk_settings_admin_write
--
-- Em todas, o USING da `for all` é SUBCONJUNTO do USING da policy de SELECT:
--
--   `_full` ⇒ `fn_is_platform_admin()` (o `_full` exige `scope = 'full'`; a pura
--   aceita qualquer admin vivo), e o papel mínimo da escrita (`admin`,
--   `manager` ou `agent`) vem sempre acompanhado da filiação
--   `organization_id in (select fn_user_org_ids())` que a leitura já exige.
--
-- Logo `select OR all` ≡ `select`, e a leitura preservada é a policy de SELECT
-- que já existia — ela NÃO é tocada aqui. Criar uma policy de leitura nova com
-- o texto da `for all` só reintroduziria `fn_role_at_least`/`_full` na leitura.
--
-- ─── O que muda ──────────────────────────────────────────────────────────────
--
-- A MESMA expressão de escrita vira três policies, com a divisão que o `for all`
-- fazia: INSERT decide pelo WITH CHECK, UPDATE por USING **e** WITH CHECK,
-- DELETE pelo USING. O nome `*_write` fica no UPDATE, que é o nome que as cercas
-- conferem; os dois novos são `*_insert` e `*_delete`, o molde das 9602…9622.
--
-- O `to authenticated` é preservado onde existia (`lead_field_proposals`,
-- `message_template_groups`); as demais continuam sem `to`, como eram — o
-- grant a `authenticated` e o `revoke` de `anon` seguem sendo a primeira cerca.
--
-- ─── O que NÃO muda ──────────────────────────────────────────────────────────
--
-- Nenhuma tabela ganha escrita que não tinha, e nenhuma perde: o alcance de
-- INSERT/UPDATE/DELETE é idêntico ao do `for all`, comando a comando, e o de
-- SELECT é o da policy de leitura de antes. Provado por
-- `tests/invariants/dez-tabelas-restantes-leitura-nao-avalia-a-regra-de-escrita.test.ts`:
-- catálogo sem `ALL` nas dez, plano da leitura sem `fn_role_at_least`/
-- `fn_is_platform_admin_full`, e a escrita recusada para quem já era recusado
-- (`manager` fora do `admin` em `voip_trunk_settings`, `agent` fora do `manager`
-- em `message_template_groups`).

-- (ai_agent_version_channels: os números em que a versão do agente atende; leitura: membro da organização; escrita: o mesmo, com papel 'admin')
drop policy if exists tenant_isolation_ai_agent_version_channels_write on public.ai_agent_version_channels;
create policy tenant_isolation_ai_agent_version_channels_write on public.ai_agent_version_channels
  for update
  using (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_version_channels_insert on public.ai_agent_version_channels;
create policy tenant_isolation_ai_agent_version_channels_insert on public.ai_agent_version_channels
  for insert
  with check (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_ai_agent_version_channels_delete on public.ai_agent_version_channels;
create policy tenant_isolation_ai_agent_version_channels_delete on public.ai_agent_version_channels
  for delete
  using (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- (automation_rules: a regra de automação da organização; leitura: membro da organização ou admin de plataforma; escrita: a mesma expressão com o poder `_full`)
drop policy if exists automation_rules_manager_write on public.automation_rules;
create policy automation_rules_manager_write on public.automation_rules
  for update
  using (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists automation_rules_manager_insert on public.automation_rules;
create policy automation_rules_manager_insert on public.automation_rules
  for insert
  with check (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists automation_rules_manager_delete on public.automation_rules;
create policy automation_rules_manager_delete on public.automation_rules
  for delete
  using (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (catalog_product_presentations: a apresentação (texto/áudio) do produto do catálogo; leitura: membro da organização ou admin de plataforma; escrita: a mesma expressão com o poder `_full` e papel 'manager')
drop policy if exists catalog_product_presentations_write on public.catalog_product_presentations;
create policy catalog_product_presentations_write on public.catalog_product_presentations
  for update
  using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists catalog_product_presentations_insert on public.catalog_product_presentations;
create policy catalog_product_presentations_insert on public.catalog_product_presentations
  for insert
  with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists catalog_product_presentations_delete on public.catalog_product_presentations;
create policy catalog_product_presentations_delete on public.catalog_product_presentations
  for delete
  using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (external_db_connections: a conexão de banco externo da organização; leitura: membro da organização; escrita: o mesmo, com papel 'admin')
drop policy if exists tenant_isolation_external_db_connections_write on public.external_db_connections;
create policy tenant_isolation_external_db_connections_write on public.external_db_connections
  for update
  using (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_external_db_connections_insert on public.external_db_connections;
create policy tenant_isolation_external_db_connections_insert on public.external_db_connections
  for insert
  with check (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists tenant_isolation_external_db_connections_delete on public.external_db_connections;
create policy tenant_isolation_external_db_connections_delete on public.external_db_connections
  for delete
  using (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- (lead_field_proposals: a proposta de campo do negócio; leitura: membro da organização com o negócio na MESMA organização; escrita: o mesmo, com papel 'agent')
drop policy if exists tenant_isolation_lead_field_proposals_write on public.lead_field_proposals;
create policy tenant_isolation_lead_field_proposals_write on public.lead_field_proposals
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = lead_field_proposals.lead_id
           and l.organization_id = lead_field_proposals.organization_id
      )
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = lead_field_proposals.lead_id
           and l.organization_id = lead_field_proposals.organization_id
      )
  );

drop policy if exists tenant_isolation_lead_field_proposals_insert on public.lead_field_proposals;
create policy tenant_isolation_lead_field_proposals_insert on public.lead_field_proposals
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = lead_field_proposals.lead_id
           and l.organization_id = lead_field_proposals.organization_id
      )
  );

drop policy if exists tenant_isolation_lead_field_proposals_delete on public.lead_field_proposals;
create policy tenant_isolation_lead_field_proposals_delete on public.lead_field_proposals
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = lead_field_proposals.lead_id
           and l.organization_id = lead_field_proposals.organization_id
      )
  );

-- (message_template_groups: o grupo de respostas rápidas da organização; leitura: membro da organização ou admin de plataforma; escrita: o mesmo, com papel 'manager')
drop policy if exists message_template_groups_write on public.message_template_groups;
create policy message_template_groups_write on public.message_template_groups
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists message_template_groups_insert on public.message_template_groups;
create policy message_template_groups_insert on public.message_template_groups
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists message_template_groups_delete on public.message_template_groups;
create policy message_template_groups_delete on public.message_template_groups
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

-- (message_templates: a resposta rápida; leitura: membro da organização (a compartilhada, de todos; a pessoal, só do dono) ou admin de plataforma; escrita: a mesma expressão do `for all`, com 'agent' para a pessoal e 'manager' para a compartilhada)
drop policy if exists message_templates_write on public.message_templates;
create policy message_templates_write on public.message_templates
  for update
  using (
    organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = (select auth.uid()) and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
  ) with check (
    organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = (select auth.uid()) and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
  );

drop policy if exists message_templates_insert on public.message_templates;
create policy message_templates_insert on public.message_templates
  for insert
  with check (
    organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = (select auth.uid()) and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
  );

drop policy if exists message_templates_delete on public.message_templates;
create policy message_templates_delete on public.message_templates
  for delete
  using (
    organization_id in (select fn_user_org_ids())
      and (
        (owner_user_id = (select auth.uid()) and fn_role_at_least(organization_id, 'agent'))
        or (owner_user_id is null and fn_role_at_least(organization_id, 'manager'))
      )
  );

-- (proposal_templates: o modelo de proposta da empresa; leitura: membro da organização ou admin de plataforma; escrita: o mesmo, com papel 'manager')
drop policy if exists proposal_templates_write on public.proposal_templates;
create policy proposal_templates_write on public.proposal_templates
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists proposal_templates_insert on public.proposal_templates;
create policy proposal_templates_insert on public.proposal_templates
  for insert
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists proposal_templates_delete on public.proposal_templates;
create policy proposal_templates_delete on public.proposal_templates
  for delete
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
  );

-- (voice_calls: a chamada de voz da organização; leitura: membro da organização; escrita: o mesmo, com papel 'agent')
drop policy if exists voice_calls_write on public.voice_calls;
create policy voice_calls_write on public.voice_calls
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists voice_calls_insert on public.voice_calls;
create policy voice_calls_insert on public.voice_calls
  for insert
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists voice_calls_delete on public.voice_calls;
create policy voice_calls_delete on public.voice_calls
  for delete
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
  );

-- (voip_trunk_settings: a configuração do trunk SIP da organização; leitura: membro da organização; escrita: o mesmo, com papel 'admin')
drop policy if exists voip_trunk_settings_admin_write on public.voip_trunk_settings;
create policy voip_trunk_settings_admin_write on public.voip_trunk_settings
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists voip_trunk_settings_admin_insert on public.voip_trunk_settings;
create policy voip_trunk_settings_admin_insert on public.voip_trunk_settings
  for insert
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

drop policy if exists voip_trunk_settings_admin_delete on public.voip_trunk_settings;
create policy voip_trunk_settings_admin_delete on public.voip_trunk_settings
  for delete
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );
