-- manifest: **A entrada da Meta que caiu no meio é retomada pelo arquivo, sem repetir efeito (#6301).** Tabela nova `efeitos_da_entrada`: uma linha por mensagem recebida cujos efeitos (carimbo, opt-out, negócio, despacho do agente) alguém começou a rodar. O INSERT é a reivindicação (o `23505` diz que outro processo já começou); `concluido_em` é o fim. O `webhook-replay` lê a linha para decidir entre rodar tudo (nenhuma linha), só o que é seguro repetir mais um aviso (começou e não terminou) e nada (terminou). Só `service_role`: RLS ligada SEM policy e `revoke` de `anon`/`authenticated` (o molde de `google_ads_purchase_destinations`). As marcas são podadas pelo cron `webhook-log-retention`, no mesmo prazo do corpo do arquivo (`WEBHOOK_LOG_BODY_RETENTION_DAYS`). Nenhum dado existente muda. Baseline INSTALL/UPDATE idempotente.
-- 9725 — a marca dos efeitos da entrada (#6301).

create table if not exists public.efeitos_da_entrada (
  message_id uuid primary key references public.messages(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  iniciado_em timestamptz not null default now(),
  concluido_em timestamptz
);

comment on table public.efeitos_da_entrada is
  'Marca dos efeitos de uma mensagem recebida: a linha nasce quando alguém começa a rodá-los (o INSERT é a reivindicação), e concluido_em diz que terminaram. Lida pelo webhook-replay para retomar a entrada que caiu no meio sem repetir efeito (#6301).';

create index if not exists efeitos_da_entrada_iniciado_em_idx
  on public.efeitos_da_entrada (iniciado_em);

alter table public.efeitos_da_entrada enable row level security;
revoke all on public.efeitos_da_entrada from public, anon, authenticated;
grant all on public.efeitos_da_entrada to service_role;

