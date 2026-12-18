-- manifest: No modo `visibility_mode = 'own_and_sector'`, o negócio do funil passa a ser visível e editável pelo setor do DONO: o papel restrito (`agent`/`ai_operator`) vê os negócios dele e os de quem está num setor em comum (`attendant_sector_members`), inclusive o do colega do mesmo setor; os outros setores continuam fora. A leitura ganha `fn_lead_sector_scope()` e uma disjunção aditiva nas policies de `crm_leads` e das quatro filhas (atividades, links, inscrições e eventos de cadência); a escrita (`fn_can_view_lead`) passa a usar a MESMA régua. Negócio sem dono segue como hoje (só gestor/admin), e `all`, `own_and_unassigned` e `own` não mudam.
--
-- ─── O defeito ──────────────────────────────────────────────────────────────
--
-- `own_and_sector` nasceu na 9214 (#4022) só para CONVERSAS. Nos negócios, a
-- leitura (`fn_lead_scope()`, 9313) só conhecia `org_wide_read` e
-- `sees_unassigned`, e `fn_can_view_lead` (9090) caía no `else false`: o
-- atendente de uma loja lia e alterava apenas os próprios negócios, sem ver o
-- do colega do mesmo setor. Era o oposto do que o modo promete e divergia da
-- régua das conversas.
--
-- ─── A solução ──────────────────────────────────────────────────────────────
--
-- 1. `fn_lead_sector_scope()` é o molde de `fn_conversation_sector_scope()`
--    (9214): devolve `(organization_id, sector_id)` do chamador SOMENTE nas
--    organizações em `own_and_sector` e para papéis restritos; zero linhas nos
--    outros modos, para viewer/manager/admin e para vínculo revogado.
-- 2. `crm_leads_select` ganha UMA disjunção aditiva: o `owner_user_id` não nulo
--    está em `attendant_sector_members` de um setor devolvido pelo escopo do
--    chamador, na MESMA organização. A condição é um `EXISTS` sobre
--    `attendant_sector_members` (PK `(organization_id, user_id, sector_id)`),
--    não subconsulta escalar sobre o dono; o ramo só é avaliado depois dos
--    ramos de plataforma/papel/dono/sem-dono, e `fn_lead_sector_scope()` vira
--    InitPlan uma vez por consulta — o custo não volta a ser por linha.
-- 3. As quatro filhas (`crm_lead_activities`, `crm_lead_links`,
--    `email_cadence_enrollments`, `email_cadence_events`) repetem a mesma
--    disjunção dentro do `EXISTS` no negócio-pai; as de cadência só são
--    reescritas quando o módulo está provisionado (`to_regclass`), e o
--    provisionador nasce com a disjunção para quem instalar o módulo depois.
-- 4. `fn_can_view_lead` passa a plpgsql para poder consultar
--    `attendant_sector_members` e `fn_lead_sector_scope()` sem quebrar a ordem
--    do baseline (a tabela nasce depois do bloco da 9090); mantém assinatura,
--    `stable`, `security definer`, search_path e grants, e a escada idêntica:
--    plataforma → papel nulo → viewer/manager/admin → dono → modo (`all`,
--    `own_and_unassigned`, `own_and_sector`, inválido=false). Negócio sem dono
--    continua sem entrar no ramo novo.
-- 5. O comentário de `lib/auth/types.ts`, o aviso da tela de atendimento e o
--    texto do modo deixam de dizer que o funil continua «só os seus».
--
-- ─── O que NÃO muda ─────────────────────────────────────────────────────────
--
-- `fn_lead_scope()` permanece com o mesmo contrato e os mesmos grants;
-- `fn_can_view_conversation()` e `fn_conversation_sector_scope()` não são
-- tocados; `fn_cadencias_provisionar()` continua idempotente e com o mesmo
-- corpo, salvo as duas disjunções do setor nas policies de leitura das
-- cadências. `crm_leads_insert/update/delete` seguem chamando
-- `fn_can_view_lead`, agora coerente com a leitura. Nenhum grant novo a anon.
--
-- Gate: tests/invariants/negocio-do-setor.test.ts (dois setores, um negócio de
-- cada, leitura/escrita/filhas + controles dos outros modos).

create or replace function public.fn_lead_sector_scope()
returns table (organization_id uuid, sector_id uuid)
language plpgsql stable security definer
set search_path = public
as $fn$
begin
  return query
    select m.organization_id, m.sector_id
      from public.attendant_sector_members m
     where m.user_id = auth.uid()
       and public.fn_user_role_in_org(m.organization_id) is not null
       and public.fn_user_role_in_org(m.organization_id) not in ('viewer','manager','admin')
       and coalesce((select z.settings->>'visibility_mode'
                       from public.organizations z
                      where z.id = m.organization_id), 'own_and_unassigned') = 'own_and_sector';
end;
$fn$;

revoke all on function public.fn_lead_sector_scope() from public, anon;
grant execute on function public.fn_lead_sector_scope() to authenticated, service_role;

comment on function public.fn_lead_sector_scope() is
  'Setores do chamador nas organizações em visibility_mode = own_and_sector (migration 9750, #6431). Uma linha por (organização, setor); zero linhas nos outros modos e para viewer/manager/admin. Lida pelas policies de crm_leads e das filhas pelo setor do DONO; não concede leitura de nada por si.';

create or replace function public.fn_can_view_lead(
  p_org uuid,
  p_owner_user_id uuid
) returns boolean
language plpgsql stable security definer
set search_path = public
as $fn$
declare
  v_role text;
  v_modo text;
begin
  if public.fn_is_platform_admin() then
    return true;
  end if;

  v_role := public.fn_user_role_in_org(p_org);
  if v_role is null then
    return false;
  end if;
  if v_role in ('viewer','manager','admin') then
    return true;
  end if;
  if p_owner_user_id = auth.uid() then
    return true;
  end if;

  v_modo := coalesce(
    (select settings->>'visibility_mode' from public.organizations where id = p_org),
    'own_and_unassigned'
  );

  if v_modo = 'all' then
    return true;
  end if;
  if v_modo = 'own_and_unassigned' then
    return p_owner_user_id is null;
  end if;
  if v_modo = 'own_and_sector' then
    return p_owner_user_id is not null
       and exists (
         select 1
           from public.attendant_sector_members m
          where m.organization_id = p_org
            and m.user_id = p_owner_user_id
            and (m.organization_id, m.sector_id) in (
              select s.organization_id, s.sector_id
                from public.fn_lead_sector_scope() s
            )
       );
  end if;
  return false;
end;
$fn$;

revoke all on function public.fn_can_view_lead(uuid, uuid) from public, anon;
grant execute on function public.fn_can_view_lead(uuid, uuid) to authenticated, service_role;

alter policy crm_lead_activities_select on public.crm_lead_activities
  using (
    (
      exists (
        select 1
          from public.crm_leads l
         where l.id = crm_lead_activities.lead_id
           and (
    (select public.fn_is_platform_admin())
    or (
      l.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.org_wide_read
      )
    )
    or (
      l.owner_user_id = (select auth.uid())
      and l.organization_id in (
        select s.organization_id from public.fn_lead_scope() s
      )
    )
    or (
      l.owner_user_id is null
      and l.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.sees_unassigned
      )
    )
    or (
      l.owner_user_id is not null
      and exists (
        select 1
          from public.attendant_sector_members m
         where m.organization_id = l.organization_id
           and m.user_id = l.owner_user_id
           and (m.organization_id, m.sector_id) in (
             select s.organization_id, s.sector_id
               from public.fn_lead_sector_scope() s
           )
      )
    )
  )
      )
    )
    or (
      lead_id is null
      and (
        (select public.fn_is_platform_admin())
        or organization_id in (
          select s.organization_id
            from public.fn_lead_scope() s
           where s.org_wide_read
        )
      )
    )
  );

alter policy crm_lead_links_select on public.crm_lead_links
  using (
    exists (
      select 1
        from public.crm_leads l
       where l.id = crm_lead_links.lead_id
         and (
    (select public.fn_is_platform_admin())
    or (
      l.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.org_wide_read
      )
    )
    or (
      l.owner_user_id = (select auth.uid())
      and l.organization_id in (
        select s.organization_id from public.fn_lead_scope() s
      )
    )
    or (
      l.owner_user_id is null
      and l.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.sees_unassigned
      )
    )
    or (
      l.owner_user_id is not null
      and exists (
        select 1
          from public.attendant_sector_members m
         where m.organization_id = l.organization_id
           and m.user_id = l.owner_user_id
           and (m.organization_id, m.sector_id) in (
             select s.organization_id, s.sector_id
               from public.fn_lead_sector_scope() s
           )
      )
    )
  )
    )
  );

alter policy crm_leads_select on public.crm_leads
  using ((
    (select public.fn_is_platform_admin())
    or (
      crm_leads.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.org_wide_read
      )
    )
    or (
      crm_leads.owner_user_id = (select auth.uid())
      and crm_leads.organization_id in (
        select s.organization_id from public.fn_lead_scope() s
      )
    )
    or (
      crm_leads.owner_user_id is null
      and crm_leads.organization_id in (
        select s.organization_id
          from public.fn_lead_scope() s
         where s.sees_unassigned
      )
    )
    or (
      crm_leads.owner_user_id is not null
      and exists (
        select 1
          from public.attendant_sector_members m
         where m.organization_id = crm_leads.organization_id
           and m.user_id = crm_leads.owner_user_id
           and (m.organization_id, m.sector_id) in (
             select s.organization_id, s.sector_id
               from public.fn_lead_sector_scope() s
           )
      )
    )
  ));

-- Módulo OPCIONAL de cadências: as tabelas só existem depois de
-- `fn_cadencias_provisionar()`. Instalação sem o módulo não tem o que reescrever;
-- a que já provisionou entra aqui. Sem a guarda, o update quebraria toda
-- instalação que não usa cadências (mesmo desenho da 9313).
do $cadencia_setor$ begin
  if to_regclass('public.email_cadence_enrollments') is null then
    return;
  end if;

drop policy if exists email_cadence_enrollments_select on public.email_cadence_enrollments;
create policy email_cadence_enrollments_select
  on public.email_cadence_enrollments
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_enrollments.lead_id
         and l.organization_id = email_cadence_enrollments.organization_id
         and (
           (select public.fn_is_platform_admin())
           or l.organization_id in (
                select s.organization_id from public.fn_lead_scope() s where s.org_wide_read
              )
           or (
                l.owner_user_id = auth.uid()
                and l.organization_id in (select s.organization_id from public.fn_lead_scope() s)
              )
           or (
                l.owner_user_id is null
                and l.organization_id in (
                     select s.organization_id from public.fn_lead_scope() s where s.sees_unassigned
                   )
              )
           or exists (
                select 1
                  from public.attendant_sector_members m
                 where m.organization_id = l.organization_id
                   and m.user_id = l.owner_user_id
                   and (m.organization_id, m.sector_id) in (
                         select s.organization_id, s.sector_id
                           from public.fn_lead_sector_scope() s
                       )
              )
         )
    )
  );

drop policy if exists email_cadence_events_select on public.email_cadence_events;
create policy email_cadence_events_select
  on public.email_cadence_events
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_events.lead_id
         and l.organization_id = email_cadence_events.organization_id
         and (
           (select public.fn_is_platform_admin())
           or l.organization_id in (
                select s.organization_id from public.fn_lead_scope() s where s.org_wide_read
              )
           or (
                l.owner_user_id = auth.uid()
                and l.organization_id in (select s.organization_id from public.fn_lead_scope() s)
              )
           or (
                l.owner_user_id is null
                and l.organization_id in (
                     select s.organization_id from public.fn_lead_scope() s where s.sees_unassigned
                   )
              )
           or exists (
                select 1
                  from public.attendant_sector_members m
                 where m.organization_id = l.organization_id
                   and m.user_id = l.owner_user_id
                   and (m.organization_id, m.sector_id) in (
                         select s.organization_id, s.sector_id
                           from public.fn_lead_sector_scope() s
                       )
              )
         )
    )
  );
end $cadencia_setor$;

-- O provisionador RECRIA as duas policies a cada instalação do módulo; nasce
-- com a disjunção do setor para que quem instalar as cadências depois desta
-- migration não volte ao escopo antigo. O resto do corpo é o vigente.
create or replace function public.fn_cadencias_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
create table if not exists public.email_cadences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  status text not null default 'rascunho',
  configuracao jsonb not null default '{}'::jsonb,
  passos jsonb not null default '[]'::jsonb,
  -- Revisão monotônica compartilhada por conteúdo/configuração/status. A API
  -- compara esta revisão ao editar/ativar: uma leitura velha não grava depois.
  versao integer not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_cadences_status_check check (status in ('rascunho','ativa','pausada')),
  constraint email_cadences_name_check check (btrim(name) <> ''),
  constraint email_cadences_passos_array check (jsonb_typeof(passos) = 'array'),
  constraint email_cadences_config_object check (jsonb_typeof(configuracao) = 'object')
);

create index if not exists idx_email_cadences_org_status
  on public.email_cadences (organization_id, status, updated_at desc);

comment on table public.email_cadences is
  'Cadência de e-mail (sequência por lead). configuracao/passos seguem o schema de lib/cadencias/schemas.ts.';

create table if not exists public.email_cadence_enrollments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cadence_id uuid not null references public.email_cadences(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  status text not null default 'ativa',
  motivo_parada text,
  origem text not null default 'manual',
  inscrito_por uuid references auth.users(id) on delete set null,
  rastreio_consentido boolean not null default false,
  consentimento_em timestamptz,
  envio_pendente_passo_id text,
  -- Id do PRÓXIMO passo a executar (null = não há mais passos: conclui).
  passo_atual_id text,
  proximo_em timestamptz not null default now(),
  -- Trava otimista da rodada: quem reivindica a linha grava até quando é dono.
  processando_ate timestamptz,
  processamento_id uuid,
  ultimo_email_em timestamptz,
  ultimo_email_passo_id text,
  emails_enviados integer not null default 0,
  aberturas integer not null default 0,
  aberturas_ultimo_email integer not null default 0,
  cliques integer not null default 0,
  primeira_abertura_em timestamptz,
  ultima_abertura_em timestamptz,
  ultimo_clique_em timestamptz,
  tentativas integer not null default 0,
  ultimo_erro text,
  concluida_em timestamptz,
  parada_em timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_cadence_enrollments_status_check check (status in ('ativa','concluida','parada')),
  constraint email_cadence_enrollments_origem_check check (origem in ('manual','tag')),
  constraint email_cadence_enrollments_motivo_check check (
    motivo_parada is null or motivo_parada in (
      'respondeu','bounce','descadastro','ganho_ou_perdido','manual','sem_email','falha'
    )
  ),
  constraint email_cadence_enrollments_parada_consistente check (
    (status = 'parada') = (motivo_parada is not null)
  ),
  constraint email_cadence_enrollments_unica unique (cadence_id, lead_id)
);

alter table public.email_cadence_enrollments add column if not exists rastreio_consentido boolean not null default false;
alter table public.email_cadence_enrollments add column if not exists consentimento_em timestamptz;
alter table public.email_cadence_enrollments add column if not exists envio_pendente_passo_id text;
alter table public.email_cadence_enrollments add column if not exists aberturas_ultimo_email integer not null default 0;
alter table public.email_cadence_enrollments add column if not exists processamento_id uuid;

-- A pergunta do worker: quais inscrições ativas já venceram.
create index if not exists idx_email_cadence_enrollments_vencidas
  on public.email_cadence_enrollments (proximo_em)
  where status = 'ativa';
create index if not exists idx_email_cadence_enrollments_lead
  on public.email_cadence_enrollments (organization_id, lead_id);
create index if not exists idx_email_cadence_enrollments_cadencia
  on public.email_cadence_enrollments (cadence_id, status, created_at desc);

create table if not exists public.email_cadence_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cadence_id uuid not null references public.email_cadences(id) on delete cascade,
  enrollment_id uuid not null references public.email_cadence_enrollments(id) on delete cascade,
  lead_id uuid not null references public.crm_leads(id) on delete cascade,
  tipo text not null,
  passo_id text,
  ator_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint email_cadence_events_tipo_check check (tipo in (
    'inscrito','reinscrito','email_enviado','email_falhou','aberto','clicado',
    'descadastrou','ramo_sim','ramo_nao','tarefa_criada','parada','concluida','limite_diario_atingido'
  ))
);

alter table public.email_cadence_events alter column metadata drop not null;

create index if not exists idx_email_cadence_events_cadencia
  on public.email_cadence_events (cadence_id, created_at desc);
create index if not exists idx_email_cadence_events_inscricao
  on public.email_cadence_events (enrollment_id, created_at desc);

-- Supressão do descadastro fora da inscrição, pelo ENDEREÇO e pelo contato.
-- Nenhuma FK que a apague com o negócio, a cadência ou a inscrição; cascata só
-- da organização. O contato é ponteiro com `on delete set null`: apagar o
-- contato não leva a recusa junto (o hash do endereço fica), e enquanto ele
-- existe o ponteiro cobre a troca de e-mail do mesmo contato. A fusão de
-- contatos reponta o ponteiro para o principal (pelo catálogo de FKs) e o hash
-- segue valendo para o endereço que ficou na lápide.
create table if not exists public.email_cadence_suppressions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email_hash text,
  contact_id uuid references public.contacts(id) on delete set null,
  origem text not null,
  created_at timestamptz not null default now(),
  constraint email_cadence_suppressions_origem_check check (origem in ('link','backfill'))
);

create index if not exists idx_email_cadence_suppressions_email
  on public.email_cadence_suppressions (organization_id, email_hash) where email_hash is not null;
create index if not exists idx_email_cadence_suppressions_contato
  on public.email_cadence_suppressions (contact_id) where contact_id is not null;

comment on table public.email_cadence_suppressions is
  'Endereço (hash por organização, fn_cadencia_hash_do_email) e contato que pediram para não receber cadências desta organização. Escrita só por fn_cadencia_descadastrar e pelo backfill; lida por fn_cadencia_inscrever e fn_cadencia_reservar_destinatario.';

-- Destinatário de cada envio: o link de descadastro carrega só o id desta
-- linha, e ela não cai com o negócio (a inscrição vira null), então o clique
-- depois de o negócio sumir ainda sabe qual endereço suprimir.
create table if not exists public.email_cadence_recipients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email_hash text not null,
  contact_id uuid references public.contacts(id) on delete set null,
  enrollment_id uuid references public.email_cadence_enrollments(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_email_cadence_recipients_contato
  on public.email_cadence_recipients (contact_id) where contact_id is not null;
create index if not exists idx_email_cadence_recipients_inscricao
  on public.email_cadence_recipients (enrollment_id) where enrollment_id is not null;

comment on table public.email_cadence_recipients is
  'Um registro por e-mail de cadência reservado para envio: organização, hash do endereço, contato e inscrição. É o que o token do link de descadastro identifica.';

-- Backfill idempotente: descadastros gravados só na linha da inscrição viram
-- supressão do contato com o hash do e-mail dele, e supressões sem hash ganham
-- o hash do e-mail atual do contato. Reaplicar não duplica nem regrava.
insert into public.email_cadence_suppressions (organization_id, email_hash, contact_id, origem, created_at)
  select e.organization_id, public.fn_cadencia_hash_do_email(e.organization_id, c.email), e.contact_id,
         'backfill', min(coalesce(e.parada_em, e.updated_at))
    from public.email_cadence_enrollments e
    join public.contacts c on c.id = e.contact_id and c.organization_id = e.organization_id
   where e.motivo_parada = 'descadastro'
     and not exists (select 1 from public.email_cadence_suppressions s
                      where s.organization_id = e.organization_id and s.contact_id = e.contact_id)
   group by e.organization_id, e.contact_id, c.email;
update public.email_cadence_suppressions s
   set email_hash = public.fn_cadencia_hash_do_email(s.organization_id, c.email)
  from public.contacts c
 where s.email_hash is null and c.id = s.contact_id and c.organization_id = s.organization_id
   and btrim(coalesce(c.email, '')) <> '';

-- ═══ RLS ═══
-- Policy e ON em linhas distintas: compatibilidade real com update.sh<=v1.63.0
-- (mesmo contrato da provisionadora0619, issue1906); RLS será provada instalada.
-- SELECT das inscrições e dos eventos segue a visibilidade do NEGÓCIO
-- (fn_lead_scope, como crm_lead_activities); a sequência, ao tenant.
-- Escrita só pelo servidor (service_role), que filtra `organization_id`
-- manualmente a partir de `requireRole()`.
alter table public.email_cadences enable row level security;
alter table public.email_cadence_enrollments enable row level security;
alter table public.email_cadence_events enable row level security;
-- Sem policy: só o servidor (service_role) lê e grava a supressão e o destinatário.
alter table public.email_cadence_suppressions enable row level security;
alter table public.email_cadence_recipients enable row level security;

drop policy if exists email_cadences_select on public.email_cadences;
create policy email_cadences_select
  on public.email_cadences
  for select to authenticated using (
    (organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin()
  );

drop policy if exists email_cadence_enrollments_select on public.email_cadence_enrollments;
create policy email_cadence_enrollments_select
  on public.email_cadence_enrollments
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_enrollments.lead_id
         and l.organization_id = email_cadence_enrollments.organization_id
         and (
           (select public.fn_is_platform_admin())
           or l.organization_id in (
                select s.organization_id from public.fn_lead_scope() s where s.org_wide_read
              )
           or (
                l.owner_user_id = auth.uid()
                and l.organization_id in (select s.organization_id from public.fn_lead_scope() s)
              )
           or (
                l.owner_user_id is null
                and l.organization_id in (
                     select s.organization_id from public.fn_lead_scope() s where s.sees_unassigned
                   )
              )
           or exists (
                select 1
                  from public.attendant_sector_members m
                 where m.organization_id = l.organization_id
                   and m.user_id = l.owner_user_id
                   and (m.organization_id, m.sector_id) in (
                         select s.organization_id, s.sector_id
                           from public.fn_lead_sector_scope() s
                       )
              )
         )
    )
  );

drop policy if exists email_cadence_events_select on public.email_cadence_events;
create policy email_cadence_events_select
  on public.email_cadence_events
  for select to authenticated using (
    ((organization_id in (select public.fn_user_org_ids())) or public.fn_is_platform_admin())
    and exists (
      select 1 from public.crm_leads l
       where l.id = email_cadence_events.lead_id
         and l.organization_id = email_cadence_events.organization_id
         and (
           (select public.fn_is_platform_admin())
           or l.organization_id in (
                select s.organization_id from public.fn_lead_scope() s where s.org_wide_read
              )
           or (
                l.owner_user_id = auth.uid()
                and l.organization_id in (select s.organization_id from public.fn_lead_scope() s)
              )
           or (
                l.owner_user_id is null
                and l.organization_id in (
                     select s.organization_id from public.fn_lead_scope() s where s.sees_unassigned
                   )
              )
           or exists (
                select 1
                  from public.attendant_sector_members m
                 where m.organization_id = l.organization_id
                   and m.user_id = l.owner_user_id
                   and (m.organization_id, m.sector_id) in (
                         select s.organization_id, s.sector_id
                           from public.fn_lead_sector_scope() s
                       )
              )
         )
    )
  );

revoke all on public.email_cadences from anon, authenticated;
revoke all on public.email_cadence_enrollments from anon, authenticated;
revoke all on public.email_cadence_events from anon, authenticated;
revoke all on public.email_cadence_suppressions from anon, authenticated;
revoke all on public.email_cadence_recipients from anon, authenticated;
grant select on public.email_cadences to authenticated;
grant select on public.email_cadence_enrollments to authenticated;
grant select on public.email_cadence_events to authenticated;
grant all on public.email_cadences to service_role;
grant all on public.email_cadence_enrollments to service_role;
grant all on public.email_cadence_events to service_role;
grant all on public.email_cadence_suppressions to service_role;
grant all on public.email_cadence_recipients to service_role;

  -- Reaplicar restaura todas as proteções na mesma transação da instalação.
  perform public.fn_proteger_modulo_provisionado();

end;
$f$;

notify pgrst, 'reload schema';
