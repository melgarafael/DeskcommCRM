-- manifest: **A tarefa do CRM exportada para o Google Tasks ganha um par estável e só de ida (#5951).** Tabela nova `crm_task_google_tasks`: uma linha por `(organization_id, task_id)` com o `google_task_id` remoto, a `connection_id` e a lista — o que impede a reexportação de criar duplicata. `updated_at` é o carimbo da última gravação do vínculo. Só `service_role`: RLS ligada SEM policy e `revoke` de `anon`/`authenticated` (o molde de `efeitos_da_entrada`). Nenhum dado existente muda. Baseline INSTALL/UPDATE idempotente; espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon; nenhuma linha nova no MANIFEST.md — a descrição mora aqui.
-- 9736 — o par da tarefa do CRM com o Google Tasks (#5951).

create table if not exists public.crm_task_google_tasks (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  task_id uuid not null references public.crm_tasks(id) on delete cascade,
  connection_id uuid not null references public.calendar_connections(id) on delete cascade,
  task_list_id text not null default '@default',
  google_task_id text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, task_id)
);

comment on table public.crm_task_google_tasks is
  'Vínculo estável de uma tarefa do CRM com a tarefa correspondente no Google Tasks (#5951). Um por tarefa: a reexportação atualiza este id em vez de criar outra. Só service_role.';

create index if not exists crm_task_google_tasks_conexao_idx
  on public.crm_task_google_tasks (organization_id, connection_id);

alter table public.crm_task_google_tasks enable row level security;
revoke all on public.crm_task_google_tasks from public, anon, authenticated;
grant all on public.crm_task_google_tasks to service_role;
