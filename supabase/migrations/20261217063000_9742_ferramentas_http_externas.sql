-- manifest: Cadastro por organização de ferramenta externa HTTP (método, URL com variáveis, parâmetros, segredo cifrado e categoria leitura/escrita), com view sem o segredo; a execução passa pela guarda de rede, audita e devolve dado tratado como não confiável (#2486).

-- 9742 — #2486. Hoje cada sistema externo exige código novo em `lib/mcp/tools/`
-- (uma ferramenta por cliente). Esta tabela é o CADASTRO de uma ferramenta
-- externa genérica de API HTTP por ORGANIZAÇÃO: o agente a enxerga como
-- ferramenta e a chama com o mapeamento configurado, sem PR por cliente.
--
-- ─── Por que organização, e não instalação ──────────────────────────────────
-- O mesmo desenho de `external_db_connections` (0372): duas empresas na mesma
-- VPS têm ERPs diferentes, e um singleton faria o agente de um cliente falar
-- com o sistema de outro.
--
-- ─── Por que a URL é TEMPLATE, e não uma URL livre ──────────────────────────
-- O cadastro é de endpoints específicos: `url_template` aceita variáveis
-- `{param}` apenas no caminho/consulta (nunca no host), e cada variável precisa
-- estar declarada em `params`. O modelo preenche valores de parâmetros, nunca
-- escolhe o host. A execução ainda passa pela guarda de rede de saída
-- (`assertSafeOutboundUrl` + `assertDestinoResolvidoSeguro`, sem seguir
-- redirecionamento): nada de rede interna, loopback ou metadata de nuvem.
--
-- ─── Por que o segredo usa AES-GCM do APP ───────────────────────────────────
-- Quem abre o segredo é o Node no momento da chamada, então a cifra acompanha
-- `ai_provider_credentials` / `external_db_connections`: AES-256-GCM com
-- `AI_CRED_AES_KEY` em `secret_encrypted`/`secret_iv`/`secret_tag`. Nunca há
-- coluna em claro; a view `external_http_tools_safe` omite as colunas cifradas
-- (e o `last4` fica só para identificação na tela).
--
-- ─── Escrita é crítica e explícita ──────────────────────────────────────────
-- `category = 'write'` só é montada no turno quando o administrador escolhe a
-- ferramenta pelo id explícito em `tool_ids` (`http_externo:<slug>`); não há
-- inclusão automática por pacote, como nas capacidades críticas do catálogo.

create table if not exists public.external_http_tools (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- Nome curto estável do cadastro; vira a ferramenta `crm_ext_<slug>` no turno.
  slug text not null,
  description text not null,
  method text not null default 'GET',
  -- URL com variáveis `{nome}` no caminho/consulta (host é fixo do cadastro).
  url_template text not null,
  -- Parâmetros autorizados: `[{ nome, tipo, obrigatorio, local }]` — `local` é
  -- `path`, `query` ou `body`. A validação de forma mora em lib/external-http-tools.
  params jsonb not null default '[]'::jsonb,
  auth_type text not null default 'none',
  -- Cabeçalho do segredo quando `auth_type = 'api_key'` (ex.: `X-Api-Key`).
  auth_header text,
  -- Segredo cifrado (AES-256-GCM). NULL quando `auth_type = 'none'`.
  secret_encrypted bytea,
  secret_iv bytea,
  secret_tag bytea,
  secret_last4 text,
  category text not null default 'read',
  enabled boolean not null default true,
  timeout_ms integer not null default 10000,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint external_http_tools_slug_uk unique (organization_id, slug),
  constraint external_http_tools_slug_formato check (slug ~ '^[a-z][a-z0-9_]{1,47}$'),
  constraint external_http_tools_method_conhecido
    check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
  constraint external_http_tools_auth_conhecido
    check (auth_type in ('none', 'bearer', 'api_key')),
  constraint external_http_tools_auth_header_coerente
    check (
      (auth_type = 'api_key' and auth_header is not null and auth_header ~ '^[A-Za-z0-9-]{1,64}$')
      or (auth_type <> 'api_key' and auth_header is null)
    ),
  constraint external_http_tools_segredo_coerente
    check (
      (auth_type = 'none' and secret_encrypted is null and secret_iv is null and secret_tag is null)
      or (
        auth_type <> 'none'
        and secret_encrypted is not null
        and secret_iv is not null
        and secret_tag is not null
      )
    ),
  constraint external_http_tools_category_conhecida
    check (category in ('read', 'write')),
  constraint external_http_tools_timeout_valido
    check (timeout_ms between 1000 and 30000)
);

comment on table public.external_http_tools is
  'Ferramenta externa genérica de API HTTP cadastrada pela organização (#2486): URL template, método, parâmetros, segredo cifrado em AES-GCM e categoria leitura/escrita. A tela lê external_http_tools_safe, sem as colunas do segredo.';
comment on column public.external_http_tools.url_template is
  'URL com variáveis {nome} somente no caminho/consulta (host fixo). Placeholders são validados contra params na aplicação; o host nunca vem do modelo.';
comment on column public.external_http_tools.secret_encrypted is
  'Ciphertext AES-256-GCM do segredo de autenticação (Bearer ou API key). Par de secret_iv/secret_tag. Sem AI_CRED_AES_KEY a leitura falha fechada.';
comment on column public.external_http_tools.category is
  'read só consulta; write é capacidade crítica e só monta no turno por escolha explícita em tool_ids (http_externo:<slug>).';

create index if not exists external_http_tools_org_idx
  on public.external_http_tools (organization_id)
  where enabled;

alter table public.external_http_tools enable row level security;

drop policy if exists tenant_isolation_external_http_tools_select on public.external_http_tools;
create policy tenant_isolation_external_http_tools_select on public.external_http_tools
  for select
  using (organization_id in (select * from public.fn_user_org_ids()));

drop policy if exists tenant_isolation_external_http_tools_write on public.external_http_tools;
create policy tenant_isolation_external_http_tools_write on public.external_http_tools
  for all
  using (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  )
  with check (
    organization_id in (select * from public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
  );

-- Privilégio explícito do tamanho do uso (#3140, migration 9037): tabela criada
-- depois de 30/10/2026 nasce inalcançável pela Data API na Supabase da nuvem sem
-- `grant` próprio. `authenticated` recebe os comandos que a RLS pressupõe (a
-- leitura org-scoped e a escrita `for all` com gate de admin); `service_role` as
-- quatro, que é o que o servidor usa; `anon`, nada.
revoke all on table public.external_http_tools from anon, authenticated, service_role;
grant select, insert, update, delete on table public.external_http_tools to authenticated, service_role;

-- View sem o segredo: a lista do cadastro é legível por qualquer membro (saber
-- que a empresa tem uma ferramenta externa não é segredo), o segredo nunca sai.
drop view if exists public.external_http_tools_safe;
create view public.external_http_tools_safe
  with (security_invoker = true)
  as
  select id, organization_id, slug, description, method, url_template, params,
         auth_type, auth_header, secret_last4, category, enabled, timeout_ms,
         created_by, created_at, updated_at
  from public.external_http_tools;

revoke all on public.external_http_tools_safe from anon;
grant select on public.external_http_tools_safe to authenticated;

drop trigger if exists trg_external_http_tools_updated_at on public.external_http_tools;
create trigger trg_external_http_tools_updated_at
  before update on public.external_http_tools
  for each row execute function public.fn_set_updated_at();

-- A tabela nasce depois das chamadas às travas de suporte do baseline: sem esta
-- chamada, a instalação nova ficaria sem as três `support_write_*` (divergência
-- real entre instalação e atualização, cobrada por
-- `baseline-e-cadeia-chegam-ao-mesmo-schema` e
-- `travas-de-suporte-cobrem-toda-tabela-na-instalacao`).
do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;
