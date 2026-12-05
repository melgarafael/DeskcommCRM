-- manifest: aba Scraper — fila de buscas de empresas por nicho e região (Google Maps ou Serper), executada por uma ponte fora do app, com modo normal, só com e-mail ou enriquecer, e centro/raio vindos do mapa
--
-- A tela grava o pedido (`na_fila`); a ponte (`scripts/scraper-ponte.ts`) pega, executa e grava
-- `empresas` (jsonb) e `situacao`. O app nunca chama o buscador direto: o programa de busca não
-- tem login e só a ponte fala com ele, em localhost. A importação para o funil é da rota, pelo
-- mesmo `createLeadHandler` de um negócio criado à mão.
create table if not exists public.scraper_buscas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  criado_por uuid,
  nicho text not null,
  local text not null,
  quantidade integer not null check (quantidade in (20, 60, 120, 200)),
  situacao text not null default 'na_fila' check (situacao in ('na_fila', 'buscando', 'concluida', 'falhou')),
  erro text,
  job_externo text,
  empresas jsonb not null default '[]'::jsonb,
  importadas text[] not null default '{}',
  created_at timestamptz not null default now(),
  iniciada_em timestamptz,
  concluida_em timestamptz
);

create index if not exists idx_scraper_buscas_org_data on public.scraper_buscas (organization_id, created_at desc);
create index if not exists idx_scraper_buscas_fila on public.scraper_buscas (created_at) where situacao = 'na_fila';

-- Modo: normal; email (só empresas com e-mail); enriquecer (lê os sites dos contatos que já existem).
alter table public.scraper_buscas add column if not exists modo text not null default 'normal';
alter table public.scraper_buscas drop constraint if exists scraper_buscas_modo_check;
alter table public.scraper_buscas add constraint scraper_buscas_modo_check check (modo in ('normal', 'email', 'enriquecer'));

-- Parâmetros do mapa, todos opcionais: centro, raio, idioma e teto de tempo.
alter table public.scraper_buscas add column if not exists lat double precision;
alter table public.scraper_buscas add column if not exists lon double precision;
alter table public.scraper_buscas add column if not exists raio_km integer;
alter table public.scraper_buscas add column if not exists idioma text not null default 'pt';
alter table public.scraper_buscas add column if not exists limite_minutos integer;
alter table public.scraper_buscas drop constraint if exists scraper_buscas_raio_check;
alter table public.scraper_buscas add constraint scraper_buscas_raio_check check (raio_km is null or raio_km between 1 and 50);
alter table public.scraper_buscas drop constraint if exists scraper_buscas_idioma_check;
alter table public.scraper_buscas add constraint scraper_buscas_idioma_check check (idioma in ('pt', 'en', 'es'));
alter table public.scraper_buscas drop constraint if exists scraper_buscas_limite_check;
alter table public.scraper_buscas add constraint scraper_buscas_limite_check check (limite_minutos is null or limite_minutos between 1 and 120);

alter table public.scraper_buscas enable row level security;

-- Quem é da organização lê. Escrevem só a rota (admin client com a organização da sessão) e a
-- ponte (service_role): não há policy de escrita de propósito.
drop policy if exists tenant_isolation_scraper_buscas_select on public.scraper_buscas;
create policy tenant_isolation_scraper_buscas_select on public.scraper_buscas
  for select using (organization_id in (select public.fn_user_org_ids()));

revoke all on public.scraper_buscas from anon, authenticated;
grant select on public.scraper_buscas to authenticated;
