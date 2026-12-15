-- 9719 — o gasto das campanhas da Meta vira linha: `meta_campaign_metrics`
--
-- manifest: cria `public.meta_campaign_metrics` — snapshot diário do gasto e das
--   métricas de campanha lidos da Graph API da Meta, um por organização. É a
--   tabela que liga o custo dos anúncios ao resultado do CRM (CPL, CPQL, CPA,
--   ROAS): o gasto deixa de existir só no Gerenciador de Anúncios e passa a
--   morar no banco, ao lado dos leads que os anúncios geraram
--   (`crm_leads.source_metadata.campaign_id`).

-- Por que existe: a tabela de campanhas da tela lê o gasto AO VIVO da
-- plataforma a cada abertura — o número some quando a cota acaba, não é
-- histórico, e nunca foi juntado ao resultado do CRM (CPL/CPQL/CPA/ROAS
-- nunca foram calculáveis). O cron `campaign-spend` fecha um dia por vez e
-- grava a linha; o endpoint de métricas soma o que gravou e cruza com os
-- negócios da organização.
--
-- A forma é a de `ad_insights_connections` (0214): RLS ligada, ZERO policies,
-- privilégio revogado de anon e authenticated, e as quatro operações para
-- service_role — quem lê e grava é o servidor, com o admin client filtrando
-- `organization_id` à mão. O token da plataforma nunca chega a esta tabela:
-- ele só lê. O gasto vem em centavos da moeda da conta (`currency` ISO 4217),
-- na mesma convenção do resto do schema.
--
-- Idempotente: `create table if not exists` + índice único. A linha por
-- (organização, conta, campanha, dia) nasce dedup: uma reexecução do dia
-- atualiza o número em vez de duplicar.

create table if not exists public.meta_campaign_metrics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  account_id text not null,
  campaign_id text not null,
  campaign_name text,
  dia date not null,
  spend_cents bigint not null default 0,
  currency text not null default 'USD',
  impressions bigint,
  clicks bigint,
  results bigint,
  cost_per_result_cents bigint,
  metrica_indicador text,
  lido_em timestamptz not null default now(),
  constraint meta_campaign_metrics_currency_iso
    check (currency ~ '^[A-Z]{3}$')
);

comment on table public.meta_campaign_metrics is
  'Snapshot diário do gasto e das métricas de campanha da Meta (Graph API insights, nível de campanha). Livro exclusivo do servidor: RLS ligada, zero policies, privilégio nulo para anon/authenticated (migration 9719). É a ponta do gasto no join com o resultado do CRM: os leads guardam `campaign_id` em `crm_leads.source_metadata` (formulário) — CPL/CPQL/CPA/ROAS saem daqui, não do Gerenciador.';
comment on column public.meta_campaign_metrics.account_id is
  'act_<id> da conta de anúncios. Sem FK: identificador da plataforma.';
comment on column public.meta_campaign_metrics.spend_cents is
  'Gasto do dia inteiro, em centavos, na moeda da conta (`currency`). A plataforma devolve gasto em unidades de moeda fracionável; convertemos para centavos no cron. `null` de métrica é AUSÊNCIA, não zero — por isso `spend_cents` default 0 e as outras métricas nulas quando a campanha não veiculou.';
comment on column public.meta_campaign_metrics.metrica_indicador is
  'O `indicator` de `results`/`cost_per_result` que a plataforma contou (ex.: `actions:onsite_conversion.messaging_conversation_started_7d`) — é ele que diz qual ação "resultado" significa nesta campanha (achado 1 do cabeçalho de insights.ts).';

create unique index if not exists meta_campaign_metrics_org_campanha_dia_uk
  on public.meta_campaign_metrics (organization_id, account_id, campaign_id, dia);
create index if not exists meta_campaign_metrics_org_dia_idx
  on public.meta_campaign_metrics (organization_id, dia);

alter table public.meta_campaign_metrics enable row level security;
revoke all on public.meta_campaign_metrics from anon, authenticated;
grant select, insert, update, delete on public.meta_campaign_metrics to service_role;

notify pgrst, 'reload schema';
