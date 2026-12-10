-- manifest: **A leitura do bloco do CRM deixa de pagar a regra de ESCRITA (#5422, fatia 7).** `crm_pipelines`, `crm_stages`, `crm_tasks`, `crm_proposal_items` e `crm_lead_attachments` declaram a escrita sem `for`, logo `for all` — e `for all` vale também para SELECT: somada por OR com a de leitura, a regra de escrita entrava no qual de TODA leitura do funil, da tarefa e da proposta, e quem lê de fora da organização pagava `fn_is_platform_admin_full()` ou `fn_role_at_least(…)` — `security definer`, avaliada por linha — para devolver zero linhas. Mesmo molde da 0553 e das 9602, 9612–9615 e 9619: a MESMA expressão de escrita vira três policies (`_insert` com o WITH CHECK, `_write` como `update` com USING+WITH CHECK, `_delete` com o USING), com os nomes que as cercas conferem por NOME preservados no UPDATE. A leitura não muda em nenhuma das 5; a escrita é subconjunto da leitura em todas, então o alcance é idêntico comando a comando. Sonda de contagem: `crm_pipelines` (escrita `_full OR (org AND manager)`, leitura `org OR plataforma` — o `_full` fica sozinho, sem o par `A OR (A AND B)` que o planner absorve).

-- 9620: a leitura do bloco do CRM não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia os helpers de
-- escrita por LINHA antes do primeiro filtro da tela. É o mesmo defeito que a
-- 0553 consertou em `catalog_products_write` e que as 9602, 9612, 9613, 9614, 9615 e 9619 consertaram
-- nas 11 tabelas de IA, nas 5 de campanha, nas 3 da agenda, na ficha do cliente,
-- no financeiro e na administração do tenant.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado do domínio: as tabelas com prefixo `crm_` que ainda pagam
-- a regra de escrita na leitura nesta base (`origin/main` @ 6ae8201, a base da medição original
-- do autor), medidas uma
-- a uma. São exatamente 5 — o bloco que a tela do funil abre em sequência:
--   crm_pipelines        (o funil: nome, vocabulário e configuração)
--   crm_stages           (as etapas do funil)
--   crm_tasks            (a tarefa da equipe, com o recorte por responsável)
--   crm_proposal_items   (o item da proposta, só em rascunho)
--   crm_lead_attachments (o anexo do negócio)
-- Ficam de fora, com motivo medido:
--   * `crm_leads`, `crm_lead_activities`, `crm_lead_links`, `crm_proposals`,
--     `crm_metas`, `crm_materiais` — já são por comando nesta base;
--   * `lead_field_proposals` — não tem o prefixo `crm_`, tem recorte próprio
--     (o `exists` no negócio pai) e fica para a fatia que tratar as propostas
--     de campo junto com `contact_field_proposals`;
--   * as demais tabelas da #5422 — outros domínios (catálogo, mensagens, voz,
--     loja/CRM legado, plataforma), listadas no corpo do PR.
--
-- ─── O que NÃO muda ─────────────────────────────────────────────────────────
--
-- A MESMA expressão de escrita vira três policies, com a MESMA divisão que o
-- `for all` fazia: INSERT decide pelo WITH CHECK, UPDATE por USING **e** WITH
-- CHECK, DELETE pelo USING. Nas cinco a escrita é subconjunto da leitura — nas
-- do funil e da tarefa porque o termo de escrita inclui o de leitura; na
-- proposta e no anexo porque a escrita é literalmente `leitura AND papel` —,
-- então o alcance do SELECT é idêntico ao de antes e o de INSERT/UPDATE/DELETE
-- também, comando a comando.
--
-- ─── Onde cada tabela escreve, e onde a leitura continua igual ───────────────
--
-- `crm_pipelines` e `crm_stages`: escrita `manager` na própria organização ou
-- poder de plataforma `_full`; leitura org-wide (`fn_user_org_ids`) ou admin de
-- plataforma. `crm_tasks`: escrita `agent` + (manager, dono/responsável da tarefa
-- ou a chave da agenda), leitura pelo mesmo `fn_can_view_task` + a chave da
-- agenda. `crm_proposal_items`: escrita `agent` e a proposta em `rascunho`;
-- leitura org-wide. `crm_lead_attachments`: escrita `agent` + o negócio na mesma
-- organização; leitura só o negócio na mesma organização. As policies de leitura
-- NÃO são tocadas em nenhuma das cinco.

-- ─── a fatia ────────────────────────────────────────────────────────────────

-- (crm_pipelines: o funil da organização; leitura: organização ou admin de plataforma; escrita: o mesmo com poder `_full`, INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists crm_pipelines_manager_write on public.crm_pipelines;
create policy crm_pipelines_manager_write on public.crm_pipelines
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_pipelines_manager_insert on public.crm_pipelines;
create policy crm_pipelines_manager_insert on public.crm_pipelines
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_pipelines_manager_delete on public.crm_pipelines;
create policy crm_pipelines_manager_delete on public.crm_pipelines
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (crm_stages: as etapas do funil; leitura: organização ou admin de plataforma; escrita: o mesmo com poder `_full`, INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists crm_stages_manager_write on public.crm_stages;
create policy crm_stages_manager_write on public.crm_stages
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_stages_manager_insert on public.crm_stages;
create policy crm_stages_manager_insert on public.crm_stages
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists crm_stages_manager_delete on public.crm_stages;
create policy crm_stages_manager_delete on public.crm_stages
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (crm_tasks: a tarefa da equipe, com o recorte por responsável da #2902; leitura: o dono/responsável ou a chave da agenda da organização; escrita: o mesmo, com papel 'agent' para cima, ou poder `_full`)
drop policy if exists crm_tasks_write on public.crm_tasks;
create policy crm_tasks_write on public.crm_tasks
  for update using (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'agent')
          and (public.fn_role_at_least(organization_id, 'manager')
               or public.fn_can_view_task(organization_id, assigned_to, created_by)
               or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  ) with check (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'agent')
          and (public.fn_role_at_least(organization_id, 'manager')
               or public.fn_can_view_task(organization_id, assigned_to, created_by)
               or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists crm_tasks_insert on public.crm_tasks;
create policy crm_tasks_insert on public.crm_tasks
  for insert with check (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'agent')
          and (public.fn_role_at_least(organization_id, 'manager')
               or public.fn_can_view_task(organization_id, assigned_to, created_by)
               or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

drop policy if exists crm_tasks_delete on public.crm_tasks;
create policy crm_tasks_delete on public.crm_tasks
  for delete using (
    public.fn_is_platform_admin_full()
      or ((organization_id in (select public.fn_user_org_ids()))
          and public.fn_role_at_least(organization_id, 'agent')
          and (public.fn_role_at_least(organization_id, 'manager')
               or public.fn_can_view_task(organization_id, assigned_to, created_by)
               or public.fn_colegas_podem_mexer_na_agenda(organization_id)))
  );

-- (crm_proposal_items: o item da proposta; leitura: organização ou admin de plataforma; escrita: organização, papel 'agent' e a proposta em 'rascunho' — item de proposta enviada não se edita)
drop policy if exists crm_proposal_items_write on public.crm_proposal_items;
create policy crm_proposal_items_write on public.crm_proposal_items
  for update using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

drop policy if exists crm_proposal_items_insert on public.crm_proposal_items;
create policy crm_proposal_items_insert on public.crm_proposal_items
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

drop policy if exists crm_proposal_items_delete on public.crm_proposal_items;
create policy crm_proposal_items_delete on public.crm_proposal_items
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (select 1 from public.crm_proposals p
                   where p.id = crm_proposal_items.proposal_id
                     and p.organization_id = crm_proposal_items.organization_id
                     and p.status = 'rascunho')
  );

-- (crm_lead_attachments: o anexo do negócio; leitura: organização e o negócio na mesma organização; escrita: o mesmo com papel 'agent' — o `exists` em crm_leads roda sob a RLS dela)
drop policy if exists tenant_isolation_crm_lead_attachments_write on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_write on public.crm_lead_attachments
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );

drop policy if exists tenant_isolation_crm_lead_attachments_insert on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_insert on public.crm_lead_attachments
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );

drop policy if exists tenant_isolation_crm_lead_attachments_delete on public.crm_lead_attachments;
create policy tenant_isolation_crm_lead_attachments_delete on public.crm_lead_attachments
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
      and exists (
        select 1 from public.crm_leads l
         where l.id = crm_lead_attachments.lead_id
           and l.organization_id = crm_lead_attachments.organization_id
      )
  );
