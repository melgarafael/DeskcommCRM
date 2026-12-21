-- manifest: **A conta de recebimento do pagamento na conversa ganha o contrato de banco da Entrega 1 (#4093/#4241, desenho do PR #6482, seções 8.2 e 13.1).** Nasce `organization_payment_gateways` com `id` próprio, no máximo UMA conta ativa por empresa (índice único parcial; a anterior não é apagada), `unique (organization_id, id)` para a FK composta de `gateway_id` na próxima fatia, `webhook_locator` — o localizador da conta no aviso (§8.4), próprio da conexão, NÃO secreto e único no banco inteiro —, `provider` conferido só pela FORMA (o vocabulário mora no registro de adaptadores do TypeScript; na Entrega 1 só `asaas`, Stripe fica fora), `mode` em `teste`/`producao`, credencial e segredo de aviso em AES-256-GCM (`*_encrypted`/`*_iv`/`*_tag` e `last4` em claro), identidade da conta lida no gateway (`account_id`/`account_name`), `webhook_id`, retrato de prontidão (`prontidao`/`prontidao_em`), `created_by` com FK em `auth.users` igual a `updated_by` e `is_active` para desligar sem apagar. A sessão não lê nem escreve as colunas cifradas: `authenticated` só recebe SELECT por COLUNA das colunas sem segredo e lê a projeção sem elas na view `organization_payment_gateways_safe` (`security_invoker = true`); `anon` não recebe nada; `service_role` recebe tudo. O portão do módulo `link_de_pagamento` passa a aceitar exceção por empresa (`MODULOS_POR_EMPRESA`) e as rotas passam a organização. Ficam fora desta fatia: serviço/resolvedor, API, telas, capacidade `recebimento_conectado`, adaptador Asaas, conferência periódica, LGPD de cobrança e as colunas da seção 8.3 em `pagamento_recebimentos`.
--
-- 9779 — conta de recebimento, primeira fatia da Entrega 1 (#4093/#4241).
--
-- ═══ A DOR ═══
--
-- O desenho de pagamentos na conversa (PR #6482, seções 8.1, 8.2 e 13.1) troca
-- o contrato do gateway por organização. O #4058/#4093 tinha uma linha por
-- organização (PK em `organization_id`) e `provider` fechado em
-- `stripe`/`asaas`; o contrato novo pede `id` próprio, no máximo UMA conta
-- ATIVA por empresa (a anterior não é apagada), uma conta que criou cada
-- cobrança, identidade da conta lida no gateway e prontidão. Esta migration
-- cria só o contrato de BANCO — nada que fale com o gateway, nenhuma rota,
-- nenhuma tela.
--
-- ═══ O QUE FICA NO BANCO ═══
--
--   id                       identidade própria da conexão;
--   organization_id          o tenant; apagar a empresa leva as contas dela;
--   (organization_id, id)    único: a próxima fatia amarra `gateway_id` por FK
--                            composta `(organization_id, gateway_id)`;
--   provider                 SÓ A FORMA (`^[a-z][a-z0-9_]{2,31}$`). O
--                            vocabulário é do registro de adaptadores no TS;
--                            na Entrega 1 só `asaas`; Stripe fora;
--   mode                     `teste` | `producao`, derivado da chave ao salvar;
--   api_key_*                credencial do provedor (ciphertext/iv/tag/last4);
--   webhook_id               id do aviso devolvido pelo gateway;
--   webhook_locator          localizador da conta no aviso (query da rota
--                            §8.4), próprio da conexão, NÃO é segredo e é
--                            único no banco inteiro (índice único);
--   webhook_secret_*         segredo do aviso, OPCIONAL: as quatro colunas
--                            andam juntas (CHECK), nulas permitidas;
--   account_id/account_name  identidade da conta LIDA no gateway, nunca digitada;
--   prontidao/prontidao_em   retrato item a item e a hora da conferência;
--   is_active                desligar sem apagar: a credencial é história de
--                            cobrança e a cobrança já emitida aponta para ela.
--
-- ═══ UMA CONTA ATIVA POR EMPRESA ═══
--
-- O índice único PARCIAL em `(organization_id) where is_active` é a regra: duas
-- contas ativas na mesma empresa colidem; desativar a primeira libera a vaga e
-- a segunda entra. A anterior continua na tabela (inativa), porque cobranças
-- antigas ainda precisam ser conferidas com a credencial DELA.
--
-- ═══ A CIFRA É A DO REPO ═══
--
-- AES-256-GCM de `lib/crypto/aes_gcm.ts` (`AI_CRED_AES_KEY`), o mesmo envelope
-- de `voip_trunk_settings` e `external_db_connections`: três colunas bytea por
-- segredo e `last4` em claro para a tela identificar a chave sem recebê-la.
--
-- ═══ A SESSÃO NÃO LÊ NEM ESCREVE SEGREDO ═══
--
-- Toda escrita é de rota do servidor (`service_role`). `authenticated` recebe
-- SELECT por COLUNA só das colunas sem segredo (molde da 0150), o que mantém a
-- view `organization_payment_gateways_safe` (`security_invoker = true`)
-- funcionando para o membro da empresa sem abrir as colunas cifradas. `anon`
-- não recebe nada. Sem policy de escrita para `authenticated`.
--
-- Idempotente: `create table if not exists`, `create ... if not exists`,
-- `drop view/policy/trigger if exists` antes de cada `create`, e `comment on`
-- dentro de guarda `to_regclass`.

create table if not exists public.organization_payment_gateways (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,

  -- Localizador da conta na query da rota de aviso (§8.4). É próprio da
  -- conexão, NÃO é segredo, e identifica a conta: único no banco inteiro.
  webhook_locator text not null default replace(gen_random_uuid()::text, '-', ''),

  -- Provedor: texto sem CHECK fechado de vocabulário. A FORMA é o que o banco
  -- confere; o registro de adaptadores do TypeScript é quem diz quais existem.
  provider text not null,
  mode text not null,

  -- AES-256-GCM (`lib/crypto/aes_gcm.ts`): nunca há coluna em claro além do last4.
  api_key_encrypted bytea not null,
  api_key_iv bytea not null,
  api_key_tag bytea not null,
  api_key_last4 text not null,

  -- Aviso registrado por API no gateway. O segredo é OPCIONAL, mas as quatro
  -- colunas andam juntas ou não existem (CHECK). O id do aviso vem do gateway.
  webhook_id text,
  webhook_secret_encrypted bytea,
  webhook_secret_iv bytea,
  webhook_secret_tag bytea,
  webhook_secret_last4 text,

  -- Identidade da conta LIDA no gateway (não digitada).
  account_id text,
  account_name text,

  -- Retrato de prontidão item a item e a hora da conferência.
  prontidao jsonb,
  prontidao_em timestamptz,

  -- Desligar sem apagar: a empresa para de cobrar e a credencial continua na
  -- linha, porque a cobrança já emitida aponta para ela.
  is_active boolean not null default true,

  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Próxima fatia: `pagamento_recebimentos.gateway_id` com FK composta
  -- `(organization_id, gateway_id)` — uma cobrança não aponta para a conta de
  -- outra empresa nem por erro de código.
  unique (organization_id, id),

  constraint organization_payment_gateways_provider_forma
    check (provider ~ '^[a-z][a-z0-9_]{2,31}$'),
  constraint organization_payment_gateways_mode_conhecido
    check (mode = any (array['teste', 'producao']::text[])),
  constraint organization_payment_gateways_segredo_coerente
    check (
      (webhook_secret_encrypted is null
        and webhook_secret_iv is null
        and webhook_secret_tag is null
        and webhook_secret_last4 is null)
      or (webhook_secret_encrypted is not null
        and webhook_secret_iv is not null
        and webhook_secret_tag is not null
        and webhook_secret_last4 is not null)
    )
);

-- ⚠️ ESTE ÍNDICE É PARTE DO CONTRATO — não é otimização: é a regra de UMA
-- conta ativa por empresa. Parcial em `is_active`, então uma conta inativa não
-- ocupa a vaga e a anterior pode conviver com a nova.
create unique index if not exists organization_payment_gateways_uma_ativa_por_empresa
  on public.organization_payment_gateways (organization_id)
  where is_active;

-- O localizador identifica a conta no aviso (§8.4): único no banco inteiro,
-- não só por empresa, para um aviso não achar duas contas.
create unique index if not exists organization_payment_gateways_webhook_locator_idx
  on public.organization_payment_gateways (webhook_locator);

-- Índice para listar as contas de uma empresa por data de criação.
create index if not exists organization_payment_gateways_org_idx
  on public.organization_payment_gateways (organization_id, created_at desc);

-- `comment on` em tabela ausente é ERRO, não aviso: tudo vai dentro da guarda.
do $conta_de_recebimento_comentarios$
begin
  if to_regclass('public.organization_payment_gateways') is not null then
    comment on table public.organization_payment_gateways is
      'Conta de recebimento PRÓPRIA da organização (Entrega 1 de pagamentos na conversa, #4093/#4241, desenho #6482 §8.2): no máximo UMA ativa por empresa, a anterior não é apagada. Credencial e segredo de aviso são cifrados com AES-256-GCM (AI_CRED_AES_KEY) e nunca saem do servidor; a tela lê organization_payment_gateways_safe.';
    comment on column public.organization_payment_gateways.provider is
      'Provedor da conta: o banco confere só a FORMA (^[a-z][a-z0-9_]{2,31}$). O vocabulário mora no registro de adaptadores do TypeScript; na Entrega 1 só asaas, Stripe fora.';
    comment on column public.organization_payment_gateways.mode is
      'teste | producao, DERIVADO do prefixo da chave ao salvar — campo digitado deixaria gravar producao com chave de teste.';
    comment on column public.organization_payment_gateways.api_key_last4 is
      'Últimos 4 caracteres da credencial, em claro, para a tela identificar qual chave está configurada sem receber a chave.';
    comment on column public.organization_payment_gateways.webhook_id is
      'Id do aviso devolvido pelo gateway ao registrar o aviso por API.';
    comment on column public.organization_payment_gateways.webhook_locator is
      'Localizador da conta na query da rota de aviso (§8.4): próprio da conexão, NÃO é segredo, e único no banco inteiro (índice único).';
    comment on column public.organization_payment_gateways.webhook_secret_last4 is
      'Últimos 4 caracteres do segredo do aviso, em claro. As quatro colunas do segredo andam juntas ou são todas nulas.';
    comment on column public.organization_payment_gateways.account_id is
      'Identificador da conta LIDO no gateway (não digitado). No Asaas é o id de GET /v3/myAccount/status/.';
    comment on column public.organization_payment_gateways.account_name is
      'Nome da conta LIDO no gateway (não digitado), para a tela mostrar "Conectado a: <nome>".';
    comment on column public.organization_payment_gateways.prontidao is
      'Retrato de prontidão item a item (chave válida, conta aprovada, chave Pix, aviso registrado, endereço público, limite diário).';
    comment on column public.organization_payment_gateways.is_active is
      'Desligar sem apagar: a organização para de cobrar e a credencial continua na linha, porque cobrança já emitida aponta para ela. No máximo uma ativa por empresa (índice único parcial).';
    comment on index public.organization_payment_gateways_uma_ativa_por_empresa is
      'No máximo UMA conta ativa por empresa (#4093/#4241): a anterior fica inativa, nunca é apagada, porque cobrança emitida aponta para ela.';
    comment on index public.organization_payment_gateways_webhook_locator_idx is
      'O localizador identifica a conta no aviso (§8.4) e precisa ser único no banco inteiro, não só por empresa.';
  end if;
end
$conta_de_recebimento_comentarios$;

drop trigger if exists trg_organization_payment_gateways_updated_at on public.organization_payment_gateways;
create trigger trg_organization_payment_gateways_updated_at
  before update on public.organization_payment_gateways
  for each row execute function public.fn_set_updated_at();

alter table public.organization_payment_gateways enable row level security;

-- Leitura: quem enxerga a organização. SEM policy de escrita para a sessão: a
-- escrita é de rota do servidor (`service_role`).
drop policy if exists tenant_isolation_organization_payment_gateways_select on public.organization_payment_gateways;
create policy tenant_isolation_organization_payment_gateways_select on public.organization_payment_gateways
  for select to authenticated
  using (organization_id in (select public.fn_user_org_ids()));

-- Garante que a policy de escrita do contrato antigo (se um banco a tiver) não
-- sobreviva à atualização.
drop policy if exists tenant_isolation_organization_payment_gateways_write on public.organization_payment_gateways;

-- ⚠️ PRIVILÉGIO EXPLÍCITO. O default ACL do baseline concede ALL ao `anon` e ao
-- `authenticated` em toda tabela nova; aqui os dois saem e só a sessão recebe
-- SELECT POR COLUNA das colunas SEM segredo (molde 0150). A view
-- `organization_payment_gateways_safe` é `security_invoker = true` e continua
-- legível porque usa só estas colunas.
revoke all on public.organization_payment_gateways from anon;
revoke all on public.organization_payment_gateways from authenticated;
grant select (
  id, organization_id, webhook_locator, provider, mode, api_key_last4,
  webhook_id, webhook_secret_last4,
  account_id, account_name, prontidao, prontidao_em,
  is_active, created_by, updated_by, created_at, updated_at
) on public.organization_payment_gateways to authenticated;
grant all on public.organization_payment_gateways to service_role;

-- View segura: NUNCA expõe as seis colunas cifradas. security_invoker = true
-- para a RLS da tabela base valer através dela.
drop view if exists public.organization_payment_gateways_safe;
create view public.organization_payment_gateways_safe
  with (security_invoker = true)
  as
  select id, organization_id, webhook_locator, provider, mode, api_key_last4,
         webhook_id, webhook_secret_last4,
         account_id, account_name, prontidao, prontidao_em,
         is_active, created_by, updated_by, created_at, updated_at
  from public.organization_payment_gateways;

revoke all on public.organization_payment_gateways_safe from anon;
grant select on public.organization_payment_gateways_safe to authenticated;
grant all on public.organization_payment_gateways_safe to service_role;

-- Travas de suporte (migration 0274): tabela criada DEPOIS do fim do baseline
-- precisa chamar a função no fim do bloco. Como `authenticated` não tem
-- insert/update/delete, a varredura mantém ZERO policies de escrita.
do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
