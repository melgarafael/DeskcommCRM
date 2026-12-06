-- manifest: **No modo "Só os seus", uma opção DESLIGADA de fábrica passa a esconder do Atendente os contatos de outros vendedores (#4381, saída 2).** A chave nova é `organizations.settings.crm.esconder_contatos_de_outros_vendedores`, no mesmo bolso das regras de contato; só o booleano `true` explícito liga e a opção é inerte fora de `visibility_mode = 'own'`. A leitura de `contacts` deixa de ser org-wide e passa por `fn_can_view_contact(p_org, p_contact_id, p_created_by_user_id)`, na moldura de `fn_can_view_lead`/`fn_can_view_conversation`: `viewer`/`manager`/`admin` e platform admin seguem vendo a empresa toda, e o `agent` no modo estrito vê a ficha quando é o criador, quando é responsável por algum negócio do contato ou por alguma conversa dele. Contato SEM dono (importação/fila, `created_by` nulo e sem negócio/conversa com responsável) continua visível — a opção esconde "os de outros vendedores", não a fila —, e o contato criado pelo próprio Atendente segue visível (#3479 não volta). Desligada (o padrão de toda instalação que já existe), a leitura continua exatamente a por organização de antes. O PR #4427 entregou a saída 1 (texto); esta migration entrega a opção da saída 2.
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
-- ─── Forma ──────────────────────────────────────────────────────────────────
--
-- `fn_can_view_contact` recebe os campos da ROW (organization_id, id,
-- created_by_user_id) — sem lookup por linha na própria `contacts` —, é STABLE,
-- SECURITY DEFINER e com `search_path` blindado, a mesma moldura de
-- `fn_can_view_lead` (0036) e `fn_can_view_conversation` (0035). Os EXISTS em
-- `crm_leads`/`conversations` rodam como o dono da função e filtram a
-- organização explicitamente — nenhuma leitura cross-tenant.
--
-- Idempotente: `create or replace` + `drop policy if exists` antes do `create`.
-- Espelho no apêndice de `supabase/baseline.sql`.

create or replace function public.fn_can_view_contact(
  p_org uuid,
  p_contact_id uuid,
  p_created_by_user_id uuid
) returns boolean
language sql stable security definer
set search_path = public
as $$
  select case
    when public.fn_is_platform_admin() then true
    when public.fn_user_role_in_org(p_org) is null then false            -- não é membro
    when public.fn_user_role_in_org(p_org) in ('viewer','manager','admin') then true
    -- role = 'agent': a opção só recorta no modo "Só os seus".
    when p_created_by_user_id = auth.uid() then true                     -- criou a ficha
    -- UMA leitura da organização decide as DUAS condições: fora do modo "Só os
    -- seus" OU com a opção desligada/ausente, a leitura segue por organização.
    when (
      select (settings->>'visibility_mode' is distinct from 'own')
          or (settings->'crm'->>'esconder_contatos_de_outros_vendedores' is distinct from 'true')
        from public.organizations
       where id = p_org
    ) then true
    when exists (
           select 1 from public.crm_leads l
            where l.organization_id = p_org
              and l.contact_id = p_contact_id
              and l.owner_user_id = auth.uid()) then true                -- dono de negócio
    when exists (
           select 1 from public.conversations c
            where c.organization_id = p_org
              and c.contact_id = p_contact_id
              and c.assigned_to_user_id = auth.uid()) then true          -- dono de conversa
    -- Sobrou: não é criador, não é dono de negócio/conversa. Só continua
    -- visível se a ficha ainda NÃO tem dono nenhum (fila/importação).
    else (
      p_created_by_user_id is null
      and not exists (
        select 1 from public.crm_leads l
         where l.organization_id = p_org
           and l.contact_id = p_contact_id
           and l.owner_user_id is not null)
      and not exists (
        select 1 from public.conversations c
         where c.organization_id = p_org
           and c.contact_id = p_contact_id
           and c.assigned_to_user_id is not null)
    )
  end;
$$;

revoke all on function public.fn_can_view_contact(uuid, uuid, uuid) from public;
revoke execute on function public.fn_can_view_contact(uuid, uuid, uuid) from anon;
grant execute on function public.fn_can_view_contact(uuid, uuid, uuid)
  to authenticated, service_role;

drop policy if exists tenant_isolation_contacts_read on public.contacts;
create policy tenant_isolation_contacts_read on public.contacts
  for select using (
    public.fn_can_view_contact(organization_id, id, created_by_user_id)
  );
