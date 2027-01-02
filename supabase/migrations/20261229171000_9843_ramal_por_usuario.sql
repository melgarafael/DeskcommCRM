-- manifest: tabela `voip_ramais`: o ramal do PABX de cada pessoa da empresa, com a senha cifrada e ilegível para o navegador, para atender e ligar pelo CRM.
--
-- 9843 — ramal por usuário. O endereço do PABX continua em `voip_trunk_settings` (um por
-- empresa); aqui mora só o que é de cada pessoa.
-- Prova: tests/invariants/voip-ramais-isolamento.test.ts.

create table if not exists public.voip_ramais (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  -- O número que as pessoas discam ("205"). Só exibição: quem autentica é `username`.
  ramal text not null check (ramal ~ '^[0-9]{2,10}$'),
  username text not null check (username ~ '^[A-Za-z0-9._+-]{1,100}$'),
  password_encrypted bytea not null,
  password_iv bytea not null,
  password_tag bytea not null,
  is_active boolean not null default true,
  -- 'pessoa': só ela. 'pessoa_depois_ia': toca nela, e a IA assume se não atender ou se o CRM
  -- dela estiver fechado. 'ia_depois_pessoa': a IA faz a triagem e passa a ligação para ela.
  -- 'ia': a IA atende do começo ao fim.
  quem_atende text not null default 'pessoa'
    check (quem_atende in ('pessoa', 'pessoa_depois_ia', 'ia_depois_pessoa', 'ia')),
  -- Nulo (ou agente apagado): o agente de voz padrão da empresa.
  ai_agent_id uuid references public.ai_agents(id) on delete set null,
  -- Muda quando usuário ou senha mudam. É o que autoriza UMA nova tentativa de registro
  -- depois de uma recusa: repetir senha errada faz o PABX bloquear o IP do servidor,
  -- e por esse IP saem os ramais de todo mundo.
  credencial_em timestamptz not null default now(),
  situacao text not null default 'pendente'
    -- 'fora_do_crm': "só a pessoa", e ela está com o CRM fechado; o ramal fica fora do PABX.
    check (situacao in ('pendente', 'conectado', 'recusado', 'sem_resposta', 'fora_do_crm')),
  situacao_em timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint voip_ramais_um_por_pessoa unique (organization_id, user_id),
  -- O par inteiro, e não só user_id: ramal de uma empresa não aponta para quem não é dela.
  constraint voip_ramais_membro_fkey foreign key (user_id, organization_id)
    references public.user_organizations(user_id, organization_id) on delete cascade
);

-- Quem instalou uma versão de teste tem a tabela com a lista antiga de opções.
alter table public.voip_ramais drop constraint if exists voip_ramais_quem_atende_check;
alter table public.voip_ramais add constraint voip_ramais_quem_atende_check
  check (quem_atende in ('pessoa', 'pessoa_depois_ia', 'ia_depois_pessoa', 'ia'));
alter table public.voip_ramais drop constraint if exists voip_ramais_situacao_check;
alter table public.voip_ramais add constraint voip_ramais_situacao_check
  check (situacao in ('pendente', 'conectado', 'recusado', 'sem_resposta', 'fora_do_crm'));

create unique index if not exists uniq_voip_ramais_numero
  on public.voip_ramais (organization_id, ramal);
create unique index if not exists uniq_voip_ramais_username
  on public.voip_ramais (organization_id, username);

alter table public.voip_ramais enable row level security;

drop policy if exists voip_ramais_select on public.voip_ramais;
create policy voip_ramais_select on public.voip_ramais
  for select to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (user_id = (select auth.uid()) or public.fn_role_at_least(organization_id, 'manager'))
  );

-- Sem policy de escrita: quem grava é a rota, com service role, porque a senha precisa ser
-- cifrada antes de chegar aqui. As colunas da senha não são legíveis nem pelo próprio dono.
revoke all on public.voip_ramais from public, anon, authenticated;
grant select (
  id, organization_id, user_id, ramal, username, is_active, quem_atende, ai_agent_id, situacao, situacao_em,
  created_at, updated_at
) on public.voip_ramais to authenticated;
grant select, insert, update, delete on public.voip_ramais to service_role;

drop trigger if exists trg_voip_ramais_set_updated_at on public.voip_ramais;
create trigger trg_voip_ramais_set_updated_at
  before update on public.voip_ramais
  for each row execute function public.fn_set_updated_at();

comment on table public.voip_ramais is
  'O ramal do PABX da empresa de cada pessoa. O voice-agent cria no Asterisk, pela ARI, os objetos ramal-<id> (lado do PABX) e web-<id> (lado do navegador).';

notify pgrst, 'reload schema';
