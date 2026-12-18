-- manifest: **A leitura do bloco de ADMINISTRAÇÃO DO TENANT deixa de pagar a regra de ESCRITA (#5422, fatia 6).** `api_tokens`, `tenant_integrations`, `webhook_sources`, `org_guardrail_layers` e `org_voice_calls` declaram a escrita sem `for`, logo `for all` — e `for all` vale também para SELECT: somada por OR com a policy de leitura, a regra de escrita entrava no qual de TODA leitura, e quem lê de FORA da organização pagava `fn_is_platform_admin_full()` — `security definer`, com a régua de sessão da 0747/0757 dentro, avaliada UMA VEZ POR LINHA — para devolver zero linhas. Mesmo molde da 0553, da 9602, da 9612, da 9613, da 9614 e da 9615: a MESMA expressão de escrita vira três policies (`_insert` com o WITH CHECK, `_write` como `update` com USING+WITH CHECK, `_delete` com o USING), com os nomes que as cercas já conferem (`api_tokens_admin_write`, `tenant_integrations_admin_write`, `webhook_sources_manager_write`, `org_guardrail_layers_admin_write`, `org_voice_calls_admin_write`) preservados no UPDATE. `api_tokens` e `tenant_integrations` guardam segredo e são lidas por rota de plataforma: a escrita continua exigindo `_full` (a régua de sessão) e a leitura continua com `fn_is_platform_admin()`, inalterada. Alcance provado igual por comparação de expressão sobre o mesmo universo (7 papéis × 2 organizações × 4 comandos): escrita ⊆ leitura nas 5, e o alcance de INSERT/UPDATE/DELETE é idêntico comando a comando. Gate: `tests/invariants/admin-do-tenant-leitura-nao-avalia-a-regra-de-escrita.test.ts` (contagem de chamadas ao helper, não relógio: 0 com o conserto, 300 com a `for all` de volta).

-- 9619: a leitura do bloco de ADMINISTRAÇÃO DO TENANT não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia o helper de
-- escrita por LINHA antes do primeiro filtro da tela. É o mesmo defeito que a
-- 0553 consertou em `catalog_products_write`, que a 9602 consertou nas 11
-- tabelas de IA, que a 9612 consertou nas 5 de campanha, que a 9613 consertou
-- nas 3 da agenda, que a 9614 consertou na ficha do cliente e no tenant e que a
-- 9615 consertou no financeiro.
--
-- Aqui o helper caro é `fn_is_platform_admin_full()`: `security definer`, com a
-- régua de sessão (0747/0757) dentro, que NÃO se expande no plano e é avaliada
-- por linha. O `fn_role_at_least(organization_id, …)` da escrita vive só no
-- WITH CHECK (ou é o mesmo da leitura), que o SELECT não avalia.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Critério declarado do domínio: as tabelas de ADMINISTRAÇÃO DO TENANT — o que
-- o cliente configura sobre a própria conta, o segredo que ela guarda e o
-- aparato de captação/voz que ela liga — medidas nesta base com a escrita ainda
-- em `for all`. São exatamente 5:
--   api_tokens            (os tokens de API da organização)
--   tenant_integrations   (a credencial OAuth do provedor de loja)
--   webhook_sources       (a fonte de captação e o segredo dela)
--   org_guardrail_layers  (a camada anti-jailbreak da organização)
--   org_voice_calls       (o opt-in do trunk de voz)
-- Ficam de fora, com motivo medido:
--   * `organizations` e `organization_settings` — são a RAIZ do tenant, não a
--     sua administração delegada; a escrita delas é `_full` puro e já tem
--     recorte próprio no apêndice da 0508 (a fatia 4 tocou `organizations`);
--   * `platform_admins`, `mfa_trusted_devices`, `support_*` — são poder de
--     PLATAFORMA, não do tenant: não têm `organization_id` e ficam fora do
--     eixo 7 papéis × 2 organizações que esta prova usa;
--   * as demais tabelas da #5422 — outros domínios (IA, campanha, agenda, CRM,
--     catálogo, financeiro, voz/mensagens), listadas no corpo do PR.
--
-- ─── Os segredos desta fatia, e o que a cerca exige ─────────────────────────
--
-- `api_tokens` (hash do token) e `tenant_integrations` (tokens OAuth e o
-- segredo do webhook) guardam segredo e são lidos por rota de plataforma. A
-- cerca `platform-admin-full-so-escreve` cobra que a policy de ESCRITA use a
-- `_full` (com a régua de sessão) e nunca a pura; ela é preservada NOS DOIS
-- lados: `api_tokens_admin_write` continua existindo com o MESMO nome e passa a
-- ser `for update`, e `tenant_integrations_admin_write` idem. A leitura segue
-- exatamente a policy de antes (`fn_is_platform_admin()` no ramo de plataforma,
-- que é mais largo e por isso não perde alcance). O que a cerca exige — escrita
-- com `_full`, leitura sem ela — continua existindo, agora com um comando por
-- policy em vez de um `for all`.
--
-- ─── O que NÃO muda ─────────────────────────────────────────────────────────
--
-- A MESMA expressão de escrita vira três policies, com a MESMA divisão que o
-- `for all` fazia: INSERT decide pelo WITH CHECK, UPDATE por USING **e** WITH
-- CHECK, DELETE pelo USING. Nas cinco a escrita é subconjunto da leitura
-- (`_full` ⇒ `fn_is_platform_admin()`), então o alcance do SELECT é idêntico ao
-- de antes e o de INSERT/UPDATE/DELETE também, comando a comando.

-- ─── a fatia ────────────────────────────────────────────────────────────────

-- (api_tokens: o token de API da organização; leitura: papel 'admin' da própria organização ou admin de plataforma; escrita: o MESMO papel 'admin' ou o poder `_full`, sem exigir filiação porque `fn_role_at_least` já a exige — INSERT e UPDATE decidem pelo WITH CHECK, igual ao `for all` que saiu)
drop policy if exists api_tokens_admin_write on public.api_tokens;
create policy api_tokens_admin_write on public.api_tokens
  for update using (
    public.fn_role_at_least(organization_id, 'admin')
      or public.fn_is_platform_admin_full()
  ) with check (
    public.fn_role_at_least(organization_id, 'admin')
      or public.fn_is_platform_admin_full()
  );

drop policy if exists api_tokens_admin_insert on public.api_tokens;
create policy api_tokens_admin_insert on public.api_tokens
  for insert with check (
    public.fn_role_at_least(organization_id, 'admin')
      or public.fn_is_platform_admin_full()
  );

drop policy if exists api_tokens_admin_delete on public.api_tokens;
create policy api_tokens_admin_delete on public.api_tokens
  for delete using (
    public.fn_role_at_least(organization_id, 'admin')
      or public.fn_is_platform_admin_full()
  );

-- (tenant_integrations: a credencial OAuth do provedor (segredo cifrado); leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full', INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists tenant_integrations_admin_write on public.tenant_integrations;
create policy tenant_integrations_admin_write on public.tenant_integrations
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_integrations_admin_insert on public.tenant_integrations;
create policy tenant_integrations_admin_insert on public.tenant_integrations
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists tenant_integrations_admin_delete on public.tenant_integrations;
create policy tenant_integrations_admin_delete on public.tenant_integrations
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (webhook_sources: a fonte de captação e o segredo dela; leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full', INSERT/UPDATE exigem papel 'manager' no WITH CHECK)
drop policy if exists webhook_sources_manager_write on public.webhook_sources;
create policy webhook_sources_manager_write on public.webhook_sources
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists webhook_sources_manager_insert on public.webhook_sources;
create policy webhook_sources_manager_insert on public.webhook_sources
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

drop policy if exists webhook_sources_manager_delete on public.webhook_sources;
create policy webhook_sources_manager_delete on public.webhook_sources
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
  );

-- (org_guardrail_layers: a camada anti-jailbreak da organização (0143); leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full', INSERT/UPDATE exigem papel 'admin' no WITH CHECK)
drop policy if exists org_guardrail_layers_admin_write on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_write on public.org_guardrail_layers
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_guardrail_layers_admin_insert on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_insert on public.org_guardrail_layers
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_guardrail_layers_admin_delete on public.org_guardrail_layers;
create policy org_guardrail_layers_admin_delete on public.org_guardrail_layers
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

-- (org_voice_calls: o opt-in da chamada de voz do trunk (0236); leitura: organização ou admin de plataforma; escrita: o mesmo com scope='full', INSERT/UPDATE exigem papel 'admin' no WITH CHECK)
drop policy if exists org_voice_calls_admin_write on public.org_voice_calls;
create policy org_voice_calls_admin_write on public.org_voice_calls
  for update using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  ) with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_voice_calls_admin_insert on public.org_voice_calls;
create policy org_voice_calls_admin_insert on public.org_voice_calls
  for insert with check (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

drop policy if exists org_voice_calls_admin_delete on public.org_voice_calls;
create policy org_voice_calls_admin_delete on public.org_voice_calls
  for delete using (
    public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
  );

