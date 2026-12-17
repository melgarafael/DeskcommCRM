-- manifest: **O repasse da comissão de indicação fica registrado por indicador e mês (#6464, saída 2).** Tabela nova `indicacao_repasses`: uma linha por indicadora e competência (`YYYY-MM`), com valor em centavos, moeda, dia do pagamento e quem marcou. A chave única `(organization_id, competencia)` é a idempotência: marcar duas vezes o mesmo mês não duplica o repasse. O painel da aba Indicações separa o que já foi pago do que está a pagar no mês e mostra o histórico e o total já repassado por indicadora. As saídas 1 (só texto na tela) e 3 (confirmação do indicador em Plano e cobrança) ficam fora desta entrega. Só `service_role`: RLS ligada SEM policy e `revoke` de `public`/`anon`/`authenticated` (o molde de `cobranca_planos` e `efeitos_da_entrada`). Nenhum dado existente muda. Baseline INSTALL/UPDATE idempotente.
-- 9749 — o repasse da comissão de indicação (#6464, saída 2).

create table if not exists public.indicacao_repasses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  competencia text not null check (competencia ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  valor_cents bigint not null check (valor_cents > 0),
  moeda text not null default 'BRL' check (moeda ~ '^[A-Z]{3}$'),
  pago_em date not null,
  marcado_por uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint indicacao_repasses_uma_por_mes unique (organization_id, competencia)
);

comment on table public.indicacao_repasses is
  'Histórico do repasse da comissão de indicação (#6464, saída 2): uma linha por indicadora e competência (YYYY-MM), gravada quando o revendedor marca o mês como pago. `organization_id` é a empresa indicadora. A chave única (organization_id, competencia) torna a marcação idempotente; o valor e a data ficam como foram pagos, sem reescrever o passado. Só o service_role lê e grava: RLS ligada sem policy, sem privilégio para anon/authenticated.';

alter table public.indicacao_repasses enable row level security;
revoke all on public.indicacao_repasses from public, anon, authenticated;
grant all on public.indicacao_repasses to service_role;
