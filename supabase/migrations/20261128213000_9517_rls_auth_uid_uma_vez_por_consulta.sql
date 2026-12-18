-- manifest: As 20 policies de `public` que chamavam `auth.uid()` fora de subconsulta passam a envolvê-la em `(select auth.uid())` — e, nas MESMAS policies, `fn_is_platform_admin()`/`fn_is_platform_admin_full()` em `(select ...)` —, para o planejador avaliar cada uma UMA vez por consulta (InitPlan) em vez de uma vez por linha. Semântica idêntica: as três funções são STABLE e sem argumento. Aviso `auth_rls_initplan` do linter do Supabase zerado. Gate: tests/invariants/rls-auth-uid-uma-vez-por-consulta.test.ts.
--
-- ─── O defeito ──────────────────────────────────────────────────────────────
--
-- `auth.uid()` é STABLE, mas, citada direto na expressão da policy, o Postgres
-- a reavalia em CADA linha candidata (lê `request.jwt.claims` e faz o cast para
-- uuid de novo). Envolta numa subconsulta sem correlação, `(select auth.uid())`,
-- ela vira um InitPlan: calculada uma vez no início da consulta, e o filtro por
-- linha passa a comparar com um parâmetro. É o conserto que a documentação do
-- Supabase recomenda para o lint `auth_rls_initplan` (0003), e o mesmo que o
-- repo já pratica nas policies novas (`fn_lead_scope`, #4323/#4338; escopo da
-- conversa, 0726).
--
-- `fn_is_platform_admin()` e `fn_is_platform_admin_full()` são do mesmo tipo
-- (STABLE, sem argumento, dependem só da sessão) e, sendo SECURITY DEFINER, não
-- se expandem: citadas direto, rodam por linha. Nas 20 policies abaixo elas
-- entram no mesmo envelope. As demais policies que as citam sem subconsulta
-- ficam como estão — fora do escopo deste PR.
--
-- ─── Por que é seguro ───────────────────────────────────────────────────────
--
-- Nenhuma expressão foi reescrita à mão. Os `alter policy` abaixo saíram do
-- catálogo de um banco fresco do `baseline.sql` (pg15, `pg_get_expr` com
-- `search_path = ''`, nomes qualificados), com a troca textual APENAS das
-- chamadas sem subconsulta. Conferido no mesmo banco, depois de aplicar:
--
--   · as 702 policies de `public`/`storage`, com todo `( SELECT f() AS f)`
--     normalizado de volta para `f()`, ficaram idênticas (cmd, roles,
--     permissive, USING e WITH CHECK) — só o envelope mudou;
--   · sem a normalização, mudaram exatamente 20;
--   · nenhuma policy de `public` chama `auth.uid()` fora de subconsulta.
--
-- `alter policy` (e não drop/create) de propósito: troca só as expressões e não
-- toca papel, comando nem permissividade. É idempotente — reaplicar grava a
-- mesma expressão.

alter policy attendant_availability_delete on public.attendant_availability
  using (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy attendant_availability_insert on public.attendant_availability
  with check (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy attendant_availability_update on public.attendant_availability
  using (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))))
  with check (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy calendar_availability_exceptions_write on public.calendar_availability_exceptions
  using (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))))
  with check (((select public.fn_is_platform_admin_full()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy calendar_connection_calendars_select on public.calendar_connection_calendars
  using (((select public.fn_is_platform_admin()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND (EXISTS ( SELECT 1
   FROM public.calendar_connections c
  WHERE ((c.id = calendar_connection_calendars.connection_id) AND ((c.user_id = (select auth.uid())) OR public.fn_role_at_least(c.organization_id, 'manager'::text))))))));

alter policy calendar_connections_dono_ou_manager_read on public.calendar_connections
  using (((select public.fn_is_platform_admin()) OR ((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy conversation_notes_delete on public.conversation_notes
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND public.fn_role_at_least(organization_id, 'agent'::text) AND ((created_by_user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)) AND (EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.organization_id = conversation_notes.organization_id) AND (c.id = conversation_notes.conversation_id) AND public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id))))));

alter policy conversation_notes_insert on public.conversation_notes
  with check (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND public.fn_role_at_least(organization_id, 'agent'::text) AND (created_by_user_id = (select auth.uid())) AND (EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.organization_id = conversation_notes.organization_id) AND (c.id = conversation_notes.conversation_id) AND public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id))))));

alter policy conversation_notes_update on public.conversation_notes
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND public.fn_role_at_least(organization_id, 'agent'::text) AND ((created_by_user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)) AND (EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.organization_id = conversation_notes.organization_id) AND (c.id = conversation_notes.conversation_id) AND public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id))))))
  with check (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND public.fn_role_at_least(organization_id, 'agent'::text) AND ((created_by_user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text)) AND (EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.organization_id = conversation_notes.organization_id) AND (c.id = conversation_notes.conversation_id) AND public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id))))));

alter policy tenant_isolation_conversation_participants_select on public.conversation_participants
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND public.fn_role_at_least(organization_id, 'agent'::text) AND (user_id = (select auth.uid()))));

alter policy conversations_select on public.conversations
  using ((( SELECT public.fn_is_platform_admin() AS fn_is_platform_admin) OR (organization_id IN ( SELECT s.organization_id
   FROM public.fn_conversation_scope() s(organization_id, org_wide_read, sees_unassigned)
  WHERE s.org_wide_read)) OR ((assigned_to_user_id = (select auth.uid())) AND (organization_id IN ( SELECT s.organization_id
   FROM public.fn_conversation_scope() s(organization_id, org_wide_read, sees_unassigned)))) OR ((assigned_to_user_id IS NULL) AND (organization_id IN ( SELECT s.organization_id
   FROM public.fn_conversation_scope() s(organization_id, org_wide_read, sees_unassigned)
  WHERE s.sees_unassigned))) OR (EXISTS ( SELECT 1
   FROM public.conversation_participants cp
  WHERE ((cp.conversation_id = conversations.id) AND (cp.organization_id = conversations.organization_id) AND (cp.user_id = (select auth.uid())) AND (cp.left_at IS NULL) AND (NOT (EXISTS ( SELECT 1
           FROM public.contacts pc
          WHERE ((pc.id = conversations.contact_id) AND (pc.organization_id = conversations.organization_id) AND pc.is_personal))))))) OR ((sector_id IS NOT NULL) AND ((organization_id, sector_id) IN ( SELECT s.organization_id,
    s.sector_id
   FROM public.fn_conversation_sector_scope() s(organization_id, sector_id))) AND (NOT (EXISTS ( SELECT 1
   FROM public.contacts pc
  WHERE ((pc.id = conversations.contact_id) AND (pc.organization_id = conversations.organization_id) AND pc.is_personal)))))));

alter policy crm_lead_activities_select on public.crm_lead_activities
  using (((EXISTS ( SELECT 1
   FROM public.crm_leads l
  WHERE ((l.id = crm_lead_activities.lead_id) AND (( SELECT public.fn_is_platform_admin() AS fn_is_platform_admin) OR (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
          WHERE s.org_wide_read)) OR ((l.owner_user_id = (select auth.uid())) AND (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)))) OR ((l.owner_user_id IS NULL) AND (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
          WHERE s.sees_unassigned))))))) OR ((lead_id IS NULL) AND (( SELECT public.fn_is_platform_admin() AS fn_is_platform_admin) OR (organization_id IN ( SELECT s.organization_id
   FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
  WHERE s.org_wide_read))))));

alter policy crm_lead_links_select on public.crm_lead_links
  using ((EXISTS ( SELECT 1
   FROM public.crm_leads l
  WHERE ((l.id = crm_lead_links.lead_id) AND (( SELECT public.fn_is_platform_admin() AS fn_is_platform_admin) OR (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
          WHERE s.org_wide_read)) OR ((l.owner_user_id = (select auth.uid())) AND (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)))) OR ((l.owner_user_id IS NULL) AND (l.organization_id IN ( SELECT s.organization_id
           FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
          WHERE s.sees_unassigned))))))));

alter policy crm_leads_select on public.crm_leads
  using ((( SELECT public.fn_is_platform_admin() AS fn_is_platform_admin) OR (organization_id IN ( SELECT s.organization_id
   FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
  WHERE s.org_wide_read)) OR ((owner_user_id = (select auth.uid())) AND (organization_id IN ( SELECT s.organization_id
   FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)))) OR ((owner_user_id IS NULL) AND (organization_id IN ( SELECT s.organization_id
   FROM public.fn_lead_scope() s(organization_id, org_wide_read, sees_unassigned)
  WHERE s.sees_unassigned)))));

alter policy message_templates_select on public.message_templates
  using ((((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((owner_user_id IS NULL) OR (owner_user_id = (select auth.uid())))) OR (select public.fn_is_platform_admin())));

alter policy message_templates_write on public.message_templates
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND (((owner_user_id = (select auth.uid())) AND public.fn_role_at_least(organization_id, 'agent'::text)) OR ((owner_user_id IS NULL) AND public.fn_role_at_least(organization_id, 'manager'::text)))))
  with check (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND (((owner_user_id = (select auth.uid())) AND public.fn_role_at_least(organization_id, 'agent'::text)) OR ((owner_user_id IS NULL) AND public.fn_role_at_least(organization_id, 'manager'::text)))));

alter policy message_participant_reply_is_not_history_update on public.messages
  using ((((sent_by_user_id = (select auth.uid())) AND (direction = 'outbound'::text) AND (sent_via = ANY (ARRAY['user'::text, 'crm'::text]))) OR (EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.id = messages.conversation_id) AND (c.organization_id = messages.organization_id) AND public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id))))))
  with check ((EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.id = messages.conversation_id) AND (c.organization_id = messages.organization_id) AND (public.fn_can_view_conversation(c.organization_id, c.assigned_to_user_id) OR ((messages.sent_by_user_id = (select auth.uid())) AND (messages.direction = 'outbound'::text) AND (messages.sent_via = ANY (ARRAY['user'::text, 'crm'::text]))))))));

alter policy tenant_isolation_organization_extensions_select on public.organization_extensions
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND ((EXISTS ( SELECT 1
   FROM public.user_organizations u
  WHERE ((u.organization_id = organization_extensions.organization_id) AND (u.user_id = (select auth.uid())) AND (u.accepted_at IS NOT NULL) AND (u.revoked_at IS NULL)))) OR (EXISTS ( SELECT 1
   FROM ( SELECT public.fn_support_context() AS s) c
  WHERE (((c.s ->> 'status'::text) = 'active'::text) AND (((c.s ->> 'organization_id'::text))::uuid = organization_extensions.organization_id)))))));

alter policy push_subscriptions_own on public.push_subscriptions
  using (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND (user_id = (select auth.uid())) AND public.fn_role_at_least(organization_id, 'viewer'::text)))
  with check (((organization_id IN ( SELECT public.fn_user_org_ids() AS fn_user_org_ids)) AND (user_id = (select auth.uid())) AND public.fn_role_at_least(organization_id, 'viewer'::text)));

alter policy user_orgs_select on public.user_organizations
  using (((user_id = (select auth.uid())) OR public.fn_role_at_least(organization_id, 'manager'::text) OR (select public.fn_is_platform_admin())));

notify pgrst, 'reload schema';
