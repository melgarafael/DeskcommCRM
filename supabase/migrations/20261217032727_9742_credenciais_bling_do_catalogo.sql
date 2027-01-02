-- manifest: **O catálogo do agente pode vir do Bling (#5217):** cria `bling_credentials` (UMA conexão por organização) para guardar o aplicativo OAuth, o `access_token`/`refresh_token` e o resumo da última sincronização. Os segredos (`client_secret_enc`, `access_token_enc`, `refresh_token_enc`) são cifrados pelo mesmo cofre dos webhooks (`fn_encrypt_oauth`, AES-256), e a tabela nasce sem GRANT para `authenticated`/`anon` — só o `service_role` (cron e rota de configuração) lê ou grava. A sincronização usa o caminho que já existe no feed (`planejarRodada` + `aplicarPlano`): produtos casados por `id_externo = "bling:<id>"` e por SKU (`codigo`) em produto manual, atualizando preço e `estoque.saldoVirtualTotal` sem duplicar; nada é apagado, item que saiu do Bling vira `ativo = false`. Token recusado não aplica nada e marca `status = 'token_expirado'`. Módulo `catalogo_por_feed` (já existente) é a chave que libera a rodada. Idempotente; espelho no apêndice do `supabase/baseline.sql`.

-- ============================================================================
-- 9742 — AS CREDENCIAIS DO BLING E A SINCRONIZAÇÃO DO CATÁLOGO (issue #5217).
--
-- ─── Por que uma tabela NOVA, e não reusar o feed ───────────────────────────
--
-- `catalog_feed_sources` guarda URL, formato e mapeamento — a fonte do feed
-- não tem onde morar segredo de aplicativo OAuth. O Bling exige client_id e
-- client_secret do aplicativo, mais access_token e refresh_token (que o Bling
-- rotaciona a cada 6 h). Guardar isso num jsonb aberto da fonte expiraria a
-- credencial em qualquer `select *` e daria à sessão um caminho de escrita que
-- ela não pode ter: a fonte é editável por `manager`, e decidir o destino de
-- uma requisição autenticada como a revenda é privilégio do servidor.
--
-- `bling_credentials` nasce sem GRANT para `authenticated` e `anon`, como
-- `amigo_credentials`: só o service role do cron/rota alcança. Os campos de
-- segredo são cifrados antes de sair do processo (`lib/webhooks/secrets.ts`,
-- RPC `fn_encrypt_oauth`, a mesma chave dos webhooks); o `client_id` fica em
-- texto porque aparece na URL de autorização e não é segredo.
--
-- ─── Uma linha por organização ──────────────────────────────────────────────
--
-- A instalação do Bling é uma por revenda: duas conexões na mesma organização
-- disputariam o mesmo produto do catálogo com dois preços. O índice único
-- fecha isso no banco, e não só na rota: quem inserir por PostgREST recebe
-- 23505 em vez de um catálogo dividido.
-- ============================================================================

create table if not exists public.bling_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,

  -- O aplicativo OAuth do Bling. `client_id` não é segredo; o `client_secret`
  -- SÓ existe cifrado.
  client_id text not null,
  client_secret_enc text not null,

  -- Tokens do fluxo authorization code. Nullable porque a linha pode existir
  -- com o aplicativo configurado e a revenda ainda não ter autorizado a conta.
  access_token_enc text,
  refresh_token_enc text,
  token_expira_em timestamptz,

  -- Desligar a conexão sem apagar a configuração — mesma semântica de
  -- `catalog_feed_sources.ativo`: o cron só lê `ativo = true`.
  ativo boolean not null default true,

  -- Vocabulário ABERTO (sem CHECK de propósito, doutrina de migrations):
  -- 'pendente' | 'conectado' | 'token_expirado' | 'erro'. Quem lê trata o que
  -- não conhece como erro, sem quebrar a atualização de um clone.
  status text not null default 'pendente',
  ultimo_erro text,

  -- O que a última rodada fez — mesmo desenho de `catalog_feed_sources`.
  ultima_sincronizacao_em timestamptz,
  ultimo_resumo jsonb,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists bling_credentials_org_key
  on public.bling_credentials (organization_id);

comment on table public.bling_credentials is
  'A conexão do catálogo com o Bling (issue #5217): aplicativo OAuth, tokens cifrados e o resumo da última sincronização. UMA por organização; o cron `catalog-bling-sync` lê as ativas. Segredo nunca em texto — o cofre é `fn_encrypt_oauth`, o mesmo dos webhooks.';

comment on column public.bling_credentials.client_secret_enc is
  'client_secret do aplicativo Bling, cifrado com fn_encrypt_oauth. Nullable nunca: a conexão sem segredo não consegue renovar token.';
comment on column public.bling_credentials.access_token_enc is
  'access_token do Bling (6 h), cifrado. O refresh_token é rotacionado pelo Bling a cada renovação.';

-- ─── RLS fechada: só o service role alcança ──────────────────────────────────
--
-- Sem policy nenhuma: `authenticated` e `anon` não têm GRANT e a RLS ligada
-- nega por padrão. Diferente de `catalog_feed_sources` (que a tela lê), a
-- credencial de ERP não é lida por sessão — quem precisa dela é o cron, que
-- usa o cliente de serviço.
alter table public.bling_credentials enable row level security;

revoke all on public.bling_credentials from public, anon, authenticated;
grant select, insert, update, delete on public.bling_credentials to service_role;

drop trigger if exists trg_bling_credentials_updated_at on public.bling_credentials;
create trigger trg_bling_credentials_updated_at
  before update on public.bling_credentials
  for each row execute function public.fn_set_updated_at();

-- Sem isto, o PostgREST segue servindo o schema velho e a tabela nova responde
-- 400 até alguém reiniciar o serviço à mão.
notify pgrst, 'reload schema';
