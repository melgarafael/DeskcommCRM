-- manifest: **No modo "Só os seus", uma opção DESLIGADA de fábrica passa a esconder do Atendente os contatos de outros vendedores (#4381, saída 2).** A chave nova é `organizations.settings.crm.esconder_contatos_de_outros_vendedores`, no mesmo bolso das regras de contato; só o booleano `true` explícito liga e a opção é inerte fora de `visibility_mode = 'own'`. A leitura de `contacts` deixa de ser org-wide e passa por `fn_contact_scope()`, o escopo resolvido UMA VEZ por consulta no molde de `fn_lead_scope()` (9313) e `fn_conversation_scope()` (0726), com a checagem por contato só no ramo do `agent` de empresa com o recorte ligado: `viewer`/`manager`/`admin` e platform admin seguem vendo a empresa toda, e o `agent` no modo estrito vê a ficha quando é o criador, quando é responsável por algum negócio do contato ou por alguma conversa dele. Contato SEM dono (importação/fila, `created_by` nulo e sem negócio/conversa com responsável) continua visível — a opção esconde "os de outros vendedores", não a fila —, e o contato criado pelo próprio Atendente segue visível (#3479 não volta). Desligada (o padrão de toda instalação que já existe), a leitura continua exatamente a por organização de antes. O PR #4427 entregou a saída 1 (texto); esta migration entrega a opção da saída 2.
--
-- 9661_contatos_so_os_do_vendedor_por_opcao — #4381, saída 2: no modo
-- "Só os seus" (`settings.visibility_mode = 'own'`), uma OPÇÃO que o admin liga
-- passa a esconder do Atendente os contatos que já são de outro vendedor.
--
-- ─── O atrito medido ────────────────────────────────────────────────────────
--
-- Conversas e negócios já respeitam o modo (`fn_can_view_conversation` /
-- `fn_can_view_lead`), mas a leitura de `contacts` era por ORGANIZAÇÃO
-- (`tenant_isolation_contacts_read`): o Atendente em "Só os seus" continuava
-- vendo a ficha do cliente que está na carteira do colega. O PR #4427 (saída 1)
-- só corrigiu o texto da tela; esta migration entrega a opção da saída 2.
--
-- ─── A opção, e por que ela NASCE DESLIGADA ─────────────────────────────────
--
-- A chave é `organizations.settings.crm.esconder_contatos_de_outros_vendedores`,
-- no MESMO bolso jsonb das outras regras de contato (`telefone_de_ficha_vazia`,
-- `cliente_pela_venda`, `duplicados_por_nome`). A régua é a delas: só o booleano
-- `true` EXPLÍCITO liga; ausente, `false`, a string `"true"` ou lixo é
-- DESLIGADO — o estado de toda instalação que já existe. Quem atualiza o
-- produto não vê a lista de contatos mudar sem alguém marcar a caixa.
--
-- A opção só age quando as DUAS condições valem: o modo é `'own'` E a chave é
-- `true`. Nos modos `all` e `own_and_unassigned`, e com a opção desligada, a
-- leitura segue exatamente a policy por organização de antes.
--
-- ─── O que é "contato do vendedor" (a decisão de produto da issue) ───────────
--
-- O contato é visível para o Atendente quando QUALQUER um vale:
--   1. ele é o criador (`contacts.created_by_user_id`);
--   2. ele é responsável por algum negócio do contato (`crm_leads.owner_user_id`);
--   3. ele é responsável por alguma conversa do contato
--      (`conversations.assigned_to_user_id`).
--
-- Contato SEM dono nenhum — criado por importação/serviço (`created_by` nulo),
-- sem negócio com responsável e sem conversa atribuída — CONTINUA VISÍVEL: a
-- opção esconde "os contatos de outros vendedores", não a fila que ainda não é
-- de ninguém. É também o que impede o #3479 de voltar: o contato que o próprio
-- Atendente cadastra nasce com `created_by_user_id` dele e segue visível mesmo
-- antes de existir conversa.
--
-- Gestor, administrador, leitor e admin de plataforma continuam vendo a
-- organização inteira, como em `fn_can_view_lead`/`fn_can_view_conversation`:
-- a restrição é do papel `agent`. O `service_role` (ingestão, importação,
-- exportação e workers) continua fora da RLS como sempre.
--

-- ═══ O CONSERTO: o que é da SESSÃO sai do caminho por linha ═══
--
-- A primeira versão desta fatia pôs a regra inteira numa função que recebia as
-- colunas da linha (`fn_can_view_contact(organization_id, id, created_by)`), e a
-- policy virou `using (fn_can_view_contact(...))`. O alcance ficou certo e o
-- custo, não: por receber colunas da linha, a função roda UMA VEZ POR LINHA para
-- todo papel, inclusive nas instalações que nunca vão marcar a caixa. Medido com
-- `pg_stat_get_xact_function_calls` (sem cronômetro), num `select count(*)` de
-- 300 contatos com a opção DESLIGADA: `fn_can_view_contact` 300,
-- `fn_user_role_in_org` 600, `fn_is_platform_admin` 300. A policy anterior fazia
-- 1 chamada de helper (`fn_user_org_ids`).
--
-- O modelo é o da casa, o mesmo de `fn_lead_scope()` (9313, #4323) e de
-- `fn_conversation_scope()` (0726, #3090): **o que depende só da sessão é
-- resolvido uma vez por consulta**, e o que depende da linha só entra no ramo em
-- que a regra por linha realmente vale.
--
-- `fn_contact_scope()` devolve, por organização a que o usuário tem acesso
-- (`fn_user_org_ids()`, a MESMA fonte de `fn_user_role_in_org` para dizer "não é
-- membro"), uma resposta só:
--
--   · `org_wide_read` — enxerga a organização inteira: papel viewer/manager/admin,
--     OU o modo não é `'own'`, OU a opção está desligada/ausente.
--
-- Para o `agent` de uma empresa com o recorte LIGADO, `org_wide_read` é falso e a
-- policy cai no ramo por contato: criador, dono de negócio, dono de conversa, ou
-- ficha sem dono nenhum (fila/importação). Esse ramo é o único que olha a linha,
-- e é `IN (select … where not org_wide_read)` — a subconsulta é InitPlan, então o
-- recorte não custa nada em quem está fora dele.
--
-- A subconsulta `(select … from public.fn_contact_scope())` é o que faz o
-- planejador avaliar o conjunto uma vez por disjunção, não por linha — o mesmo
-- desenho da `crm_leads_select`.
--
-- ═══ VISIBILIDADE IDÊNTICA (a policy não afrouxa nem aperta) ═══
--
-- A escada da primeira versão é preservada cláusula por cláusula:
--
--   1. `fn_is_platform_admin()` ⇒ tudo (primeira disjunção);
--   2. não é membro da organização ⇒ nada: `fn_user_org_ids()` não devolve a
--      organização, e nenhuma disjunção casa — nem a do criador, porque ela
--      também exige o conjunto;
--   3. papel viewer/manager/admin ⇒ tudo (dobrado em `org_wide_read`);
--   4. criador da ficha ⇒ vê, em qualquer organização em que seja membro;
--   5. `agent` com o recorte ligado ⇒ criador, dono de negócio, dono de conversa,
--      ou ficha sem dono nenhum; qualquer outro caso ⇒ não vê;
--   6. fora do modo `'own'` ou com a opção desligada ⇒ `org_wide_read`, que é a
--      policy por organização de antes (o padrão de toda instalação existente).
--
-- O invariante `tests/invariants/contatos-do-colega-no-modo-so-os-seus.test.ts`
-- confere o alcance linha a linha em cinco organizações (opção ligada, desligada,
-- modo `all`, fila sem dono e organização alheia) e passou a contar CHAMADAS com
-- o mesmo `pg_stat_get_xact_function_calls`: 300 contatos e **zero** chamadas do
-- caminho por linha com a opção desligada.
--
-- Idempotente: `create or replace` + `drop policy if exists` antes do `create`.
-- Espelho no apêndice de `supabase/baseline.sql`.

-- O escopo por organização, resolvido uma vez por consulta.
--
-- `stable` + `security definer` + search_path blindado, como as irmãs
-- `fn_lead_scope`/`fn_conversation_scope`: o corpo lê `user_organizations` e
-- `organizations` (a RLS de ambas mostra só o que é do próprio usuário, mas o
-- definer mantém o comportamento independente de quem chama) e o EXECUTE fica
-- com authenticated/service_role.
create or replace function public.fn_contact_scope()
returns table (organization_id uuid, org_wide_read boolean)
language sql stable security definer
set search_path = public
as $$
  select o.organization_id,
         public.fn_user_role_in_org(o.organization_id) in ('viewer','manager','admin')
           or not (
             coalesce((select z.settings->>'visibility_mode' from public.organizations z
                        where z.id = o.organization_id), 'own_and_unassigned') = 'own'
             and coalesce((select z.settings->'crm'->>'esconder_contatos_de_outros_vendedores' from public.organizations z
                            where z.id = o.organization_id), 'false') = 'true'
           )
  from public.fn_user_org_ids() as o(organization_id);
$$;

revoke all on function public.fn_contact_scope() from public, anon;
grant execute on function public.fn_contact_scope() to authenticated, service_role;

-- A checagem POR CONTATO, e só ela, roda em `security definer`.
--
-- Sem isto a policy entra em **recursão infinita**: `conversations_select`
-- pergunta por `contacts.is_personal`, e a policy de `contacts` que acabamos de
-- escrever pergunta por `conversations.assigned_to_user_id` — o Postgres detecta
-- o ciclo e aborta a consulta ("infinite recursion detected in policy for
-- relation contacts"), derrubando tudo que toca contato por RLS: agenda,
-- relatório por canal, carimbo de reunião. Medido em `pnpm test:invariants`:
-- 389 falhas em 85 arquivos, todas nascidas desse ciclo.
--
-- O `definer` corta o ciclo porque as duas leituras internas deixam de passar
-- pela RLS. O custo continua contido: esta função só é chamada no ramo em que a
-- organização veio com `org_wide_read = false` (o `and` da disjunção 4), ou
-- seja, com a opção desligada — o padrão de toda instalação existente — ela
-- nunca é chamada.
create or replace function public.fn_contact_visivel_por_dono(
  p_organization_id uuid,
  p_contact_id uuid,
  p_created_by_user_id uuid
)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
begin
  -- 0149: `security definer` que recebe a organização por ARGUMENTO confere de
  -- qual organização é quem chamou — rodando como dono, a função passa por cima
  -- da RLS, e sem esta conferência um usuário do tenant A chamaria com o id do
  -- tenant B. Custa uma leitura de `fn_user_org_ids()`, e só no ramo do recorte.
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = p_organization_id
  ) then
    raise exception 'caller_not_authorized_for_org';
  end if;

  return exists (
           select 1 from public.crm_leads l
            where l.organization_id = p_organization_id
              and l.contact_id = p_contact_id
              and l.owner_user_id = (select auth.uid())
         )
      or exists (
           select 1 from public.conversations c
            where c.organization_id = p_organization_id
              and c.contact_id = p_contact_id
              and c.assigned_to_user_id = (select auth.uid())
         )
      or (
           p_created_by_user_id is null
           and not exists (
             select 1 from public.crm_leads l
              where l.organization_id = p_organization_id
                and l.contact_id = p_contact_id
                and l.owner_user_id is not null
           )
           and not exists (
             select 1 from public.conversations c
              where c.organization_id = p_organization_id
                and c.contact_id = p_contact_id
                and c.assigned_to_user_id is not null
           )
         );
end;
$$;

revoke all on function public.fn_contact_visivel_por_dono(uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_contact_visivel_por_dono(uuid, uuid, uuid) to authenticated, service_role;

drop policy if exists tenant_isolation_contacts_read on public.contacts;
create policy tenant_isolation_contacts_read on public.contacts
  for select using (
    -- 1. plataforma: a primeira disjunção, sem argumento (InitPlan).
    (select public.fn_is_platform_admin())
    -- 2. papel amplo, modo não estrito ou opção desligada: a empresa toda.
    or organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read)
    -- 3. o criador da ficha, em organização de que é membro.
    or (
      created_by_user_id = (select auth.uid())
      and organization_id in (select s.organization_id from public.fn_contact_scope() s)
    )
    -- 4. o ramo por CONTATO, e só ele: `agent` de empresa com o recorte ligado.
    -- A checagem mora numa função `security definer` porque as tabelas que ela
    -- consulta (`conversations`, `crm_leads`) apontam de volta para `contacts` e
    -- a policy entraria em recursão. Chamada só quando `org_wide_read` é falso.
    or (
      organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
      and public.fn_contact_visivel_por_dono(organization_id, id, created_by_user_id)
    )
  );
