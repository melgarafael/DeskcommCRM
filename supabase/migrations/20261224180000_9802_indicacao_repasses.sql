-- manifest: **O repasse da comissão de indicação fica registrado por indicador, mês e moeda (#6464, saída 2), sobrevive à exclusão da empresa indicadora e aceita estorno auditado.** Tabela nova `indicacao_repasses`: uma linha por indicadora (`organization_id`), competência (`YYYY-MM`) e moeda, com valor em centavos, dia do pagamento, nome da indicadora no momento da marcação (`indicadora_nome`) e quem marcou. A chave única parcial `(organization_id, competencia, moeda)` com `where estornado_em is null` torna a marcação idempotente no mesmo par e libera o mês para um novo lançamento depois de um estorno; o estorno grava `estornado_em`/`estornado_por` e mantém a linha original para auditoria. `organization_id`, `marcado_por` e `estornado_por` são `on delete set null`: excluir a empresa ou o usuário não apaga o histórico (o nome da indicadora fica na linha e o campo de quem marcou vira null). O painel da aba Indicações separa o que já foi pago do que está a pagar no mês, mostra o histórico (inclusive estornados e empresas excluídas) e o total já repassado por indicadora. As saídas 1 (só texto na tela) e 3 (confirmação do indicador em Plano e cobrança) ficam fora desta entrega. Só `service_role`: RLS ligada SEM policy e `revoke` de `public`/`anon`/`authenticated` (o molde de `cobranca_planos` e `efeitos_da_entrada`). Nenhum dado existente muda. Baseline INSTALL/UPDATE idempotente.
-- 9802 — o repasse da comissão de indicação (#6464, saída 2).

create table if not exists public.indicacao_repasses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete set null,
  indicadora_nome text not null check (btrim(indicadora_nome) <> ''),
  competencia text not null check (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  valor_cents bigint not null check (valor_cents > 0),
  moeda text not null default 'BRL' check (moeda ~ '^[A-Z]{3}$'),
  pago_em date not null,
  marcado_por uuid references auth.users(id) on delete set null,
  estornado_em timestamptz,
  estornado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint indicacao_repasses_estorno_coerente check (estornado_por is null or estornado_em is not null)
);

create unique index if not exists indicacao_repasses_uma_por_mes_e_moeda
  on public.indicacao_repasses (organization_id, competencia, moeda)
  where estornado_em is null;

comment on table public.indicacao_repasses is
  'Histórico do repasse da comissão de indicação (#6464, saída 2): uma linha por indicadora, competência (YYYY-MM) e moeda, gravada quando o revendedor marca o pagamento. `organization_id` é a empresa indicadora; `indicadora_nome` guarda o nome no momento da marcação para o histórico sobreviver à exclusão da empresa (`organization_id` vira null por `on delete set null`). A chave única parcial (organization_id, competencia, moeda) where estornado_em is null é a idempotência; um lançamento errado recebe estorno (`estornado_em`/`estornado_por`) sem apagar a linha original, e o mês volta a aceitar um novo lançamento. `marcado_por` e `estornado_por` são `on delete set null`: se o usuário for apagado, o campo vira null e o repasse permanece. Só o service_role lê e grava: RLS ligada sem policy, sem privilégio para anon/authenticated.';

comment on column public.indicacao_repasses.indicadora_nome is
  'Nome da empresa indicadora no momento da marcação; o histórico continua visível depois que a empresa é excluída.';

comment on column public.indicacao_repasses.marcado_por is
  'Quem marcou o repasse como pago. `on delete set null`: se esse usuário for apagado, a coluna vira null e o repasse permanece no histórico.';

comment on column public.indicacao_repasses.estornado_em is
  'Quando o repasse foi estornado; null = lançamento vigente. O estorno mantém a linha original.';

comment on column public.indicacao_repasses.estornado_por is
  'Quem estornou o repasse. `on delete set null`: se esse usuário for apagado, a coluna vira null e o estorno permanece (estornado_em).';

alter table public.indicacao_repasses enable row level security;
revoke all on public.indicacao_repasses from public, anon, authenticated;
grant all on public.indicacao_repasses to service_role;
