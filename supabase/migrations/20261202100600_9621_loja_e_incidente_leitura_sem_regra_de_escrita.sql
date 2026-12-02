-- manifest: **A leitura da vitrine Nuvemshop e do incidente deixa de pagar a regra de ESCRITA (#5422, fatia 8).** `nuvemshop_products` e `incidents` declaram a escrita sem `for`, logo `for all` — e `for all` vale também para SELECT: somada por OR com a de leitura, a regra de escrita entrava no qual de TODA leitura das duas, e quem lê de fora da organização pagava `fn_is_platform_admin_full()` — `security definer`, avaliada por linha — para devolver zero linhas. Mesmo molde da 0553 e das 9602, 9612–9615, 9619 e 9620: a MESMA expressão de escrita vira três policies (`_insert` com o WITH CHECK, `_write` como `update` com USING+WITH CHECK, `_delete` com o USING), com os nomes que as cercas conferem por NOME preservados no UPDATE. A leitura não muda em nenhuma das duas; a escrita é subconjunto da leitura em ambas (`_full` ⇒ `fn_is_platform_admin()`), então o alcance é idêntico comando a comando. Sonda de contagem: `nuvemshop_products` (escrita `org OR _full`, leitura `org OR plataforma` — o `_full` fica sozinho, sem o par `A OR (A AND B)` que o planner absorve).

-- 9621: a leitura da vitrine e do incidente não avalia a regra de escrita
--
-- ─── O defeito ───────────────────────────────────────────────────────────────
--
-- Policy sem `for` é `for all`, e `for all` inclui SELECT. Com duas permissivas
-- valendo para a leitura, o plano soma as duas por OR e avalia os helpers de
-- escrita por LINHA antes do primeiro filtro da tela. É o mesmo defeito que a
-- 0553 consertou em `catalog_products_write` e que as 9602, 9612–9615, 9619 e 9620 consertaram
-- nas 11 tabelas de IA, nas 5 de campanha, nas 3 da agenda, na ficha do cliente,
-- no financeiro, na administração do tenant e no bloco do CRM.
--
-- ─── A fatia, e o critério dela ──────────────────────────────────────────────
--
-- Medição desta base (`origin/main` @ 6ae8201, a base da medição original do autor, baseline aplicado
-- em Postgres 15):
-- 104 tabelas de `public` ainda têm policy para ALL. Dessas, 96 pertencem a
-- blocos já entregues ou em PR aberto (IA, campanha, agenda, contatos/
-- organizações, financeiro, administração do tenant, CRM) ou são `*_all` cuja
-- escrita é LITERALMENTE a leitura (`organization_id in fn_user_org_ids()` nas
-- duas pontas) — nessas o OR da leitura é `A OR A`, não há chamada a tirar.
--
-- Critério declarado, medido uma a uma: as tabelas do bloco `fix(2000)` do
-- apêndice cuja `_write` ainda é `for all`, cuja LEITURA tem policy própria
-- (portanto separável sem inventar acesso) e cujo termo de escrita cita
-- `fn_is_platform_admin_full()` SEM que a leitura o cite. Sobram exatamente duas:
--   nuvemshop_products (a vitrine: o produto sincronizado da loja)
--   incidents         (o incidente de plataforma)
-- Ficam de fora, com motivo MEDIDO no mesmo baseline:
--   * `orders`, `lgpd_requests`, `merge_queue` — a `for all` é a ÚNICA regra de
--     leitura delas: separar não tira a chamada (a leitura continuaria pagando
--     `_full`) e trocar o termo da leitura AMPLIARIA o alcance. Ficam para a
--     fatia que decidir a leitura delas, que é outra pergunta;
--   * `channel_session_warmup` — mesma forma, mas é do bloco dos CANAIS
--     (`channel_knobs`, `channel_session_health`, `agent_inbox_items`), que anda
--     junto; separá-la aqui partiria o domínio;
--   * as 96 restantes — já entregues, em PR aberto, ou sem helper a tirar.
--
-- ─── O que NÃO muda ─────────────────────────────────────────────────────────
--
-- A MESMA expressão de escrita vira três policies, com a MESMA divisão que o
-- `for all` fazia: INSERT decide pelo WITH CHECK, UPDATE por USING **e** WITH
-- CHECK, DELETE pelo USING. Nas duas a escrita é subconjunto da leitura —
-- `fn_is_platform_admin_full()` exige `scope = 'full'` e o `aal2` de quem tem
-- TOTP verificado, e `fn_is_platform_admin()` exige só ser platform admin —,
-- então o alcance do SELECT é idêntico ao de antes e o de INSERT/UPDATE/DELETE
-- também, comando a comando. As policies de leitura NÃO são tocadas.
--
-- ─── Onde cada tabela escreve, e onde a leitura continua igual ───────────────
--
-- `nuvemshop_products`: escrita `na própria organização` ou poder de plataforma
-- `_full`; leitura `na própria organização` ou admin de plataforma.
-- `incidents`: escrita só poder `_full`; leitura só admin de plataforma (a
-- tabela é da plataforma, não do tenant).

-- ─── a fatia ────────────────────────────────────────────────────────────────

-- (nuvemshop_products: o produto sincronizado da loja; leitura: organização ou admin de plataforma; escrita: o mesmo com poder `_full`)
drop policy if exists nuvemshop_products_tenant_write on public.nuvemshop_products;
create policy nuvemshop_products_tenant_write on public.nuvemshop_products
  for update using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  ) with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists nuvemshop_products_tenant_insert on public.nuvemshop_products;
create policy nuvemshop_products_tenant_insert on public.nuvemshop_products
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

drop policy if exists nuvemshop_products_tenant_delete on public.nuvemshop_products;
create policy nuvemshop_products_tenant_delete on public.nuvemshop_products
  for delete using (
    organization_id in (select public.fn_user_org_ids())
      or public.fn_is_platform_admin_full()
  );

-- (incidents: o incidente de plataforma; leitura: só admin de plataforma; escrita: só poder `_full` — o `support_readonly` lê e não escreve)
drop policy if exists incidents_admin_write on public.incidents;
create policy incidents_admin_write on public.incidents
  for update using (
    public.fn_is_platform_admin_full()
  ) with check (
    public.fn_is_platform_admin_full()
  );

drop policy if exists incidents_admin_insert on public.incidents;
create policy incidents_admin_insert on public.incidents
  for insert with check (
    public.fn_is_platform_admin_full()
  );

drop policy if exists incidents_admin_delete on public.incidents;
create policy incidents_admin_delete on public.incidents
  for delete using (
    public.fn_is_platform_admin_full()
  );
