-- manifest: **O dono da instalação agenda a atualização do servidor para uma data e hora (tabela `system_update_schedules` + função `fn_system_update_dispatch_schedule`).** Hoje o único gatilho é o clique em "Atualizar agora": quem quer atualizar de madrugada precisa estar de pé no horário. O agendamento guarda a intenção (`scheduled_at`, `to_version` travada no clique) e o run NÃO nasce no clique: nasce no heartbeat do agente do host, quando `scheduled_at <= now()`, na função SQL atômica abaixo (`for update skip locked` + insert do run em `dispatched` + update do agendamento), de modo que dois heartbeats concorrentes criam exatamente UM run. O índice único parcial garante no máximo um agendamento `scheduled` por instalação. Tabela de plataforma (sem `organization_id`), RLS ligada e zero policies, privilégio só ao `service_role`. A recusa do banco (`23505` do índice único de run `dispatched`, `P0001 extension_preparation_in_progress` da cerca das extensões) NÃO perde o agendamento: a função o mantém `scheduled` e registra o motivo em `deferred_reason`. O despacho só vale até 30 minutos depois do horário (teto de atraso); passado isso o agendamento segue `scheduled` e vira `overdue` para o admin. Agendamento de autor que deixou de ser dono pleno da instalação é dispensado (`author_revoked`). Migration aditiva e idempotente; o `agent.sh` não muda. Espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon (cria função).
--
-- ── O problema ───────────────────────────────────────────────────────────────
--
-- O pedido de atualização é uma linha em `system_update_runs` com
-- `status = 'dispatched'`, criada pela rota manual no clique. O agente do host a
-- lê no próximo heartbeat e executa. Agendar para as 03h exige que algo crie essa
-- linha às 03h — e esse "algo" só pode ser o próprio heartbeat, a única hora em
-- que o app tem certeza de que o host está vivo e acabou de reportar a versão.
--
-- ── O desenho ────────────────────────────────────────────────────────────────
--
-- 1. `system_update_schedules` guarda a INTENÇÃO. A versão-alvo é travada no
--    agendamento (`to_version`): trocar o horário não troca a versão.
-- 2. `fn_system_update_dispatch_schedule(p_from_version)` é chamada pelo
--    heartbeat. Em UMA transação, trava a linha vencida (`for update skip
--    locked`: o segundo heartbeat concorrente enxerga zero linhas e devolve
--    `none`), insere o run igual ao da rota manual (`requested_by` = quem agendou)
--    e marca o agendamento `dispatched` com o `run_id`.
-- 3. A elegibilidade (instalação personalizada, identidade não confirmada, sem
--    versão nova) é conferida no TypeScript, ANTES da chamada, pela MESMA regra
--    da rota manual (`lib/system/pedido-de-atualizacao.ts`). Falha transitória
--    adia; falha permanente dispensa o agendamento com `reason`.
--
-- ── Por que a recusa do banco não derruba o agendamento ──────────────────────
--
-- O insert do run pode ser recusado por duas cercas que já existem: o índice
-- único parcial `uniq_system_update_runs_dispatched` (0090: só um run em
-- andamento) e o gatilho `extensions_guard_core_update` (0271: não atualiza o
-- núcleo com extensão em preparação). Nos dois casos o bloco `exception` captura
-- o erro, o sub-bloco é desfeito, e a função devolve `deferred` com o motivo,
-- mantendo o agendamento `scheduled` (com `deferred_reason`) para a próxima batida.
--
-- Sem dado tocado: tabela nova, vazia. Reverter o PR desliga tudo.
create table if not exists public.system_update_schedules (
  id uuid primary key default gen_random_uuid(),
  scheduled_at timestamptz not null,
  -- Versão-alvo travada no momento de agendar (de `system_version.latest_version`).
  to_version text not null default '',
  status text not null default 'scheduled',
  -- Quem agendou ou, se remarcou, quem remarcou por último: é o autor que o
  -- despacho confere (sem escopo pleno, o agendamento é dispensado).
  created_by uuid references auth.users (id) on delete set null,
  cancelled_by uuid references auth.users (id) on delete set null,
  -- O run que nasceu deste agendamento (preenchido no despacho).
  run_id uuid references public.system_update_runs (id) on delete set null,
  -- Por que o despacho foi adiado (agendamento ainda `scheduled`); vocabulário aberto.
  deferred_reason text,
  deferred_at timestamptz,
  -- Por que o agendamento foi dispensado (`dismissed`); vocabulário aberto.
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint system_update_schedules_status_check
    check (status in ('scheduled', 'dispatched', 'cancelled', 'dismissed'))
);

comment on table public.system_update_schedules is
  'Agendamento da atualização do servidor (instalação, não tenant). No máximo UM `scheduled`; o run nasce no heartbeat do agente, em fn_system_update_dispatch_schedule, quando scheduled_at <= now(). Lida e escrita só server-side por service_role. Ver lib/system/agendamento.ts.';
comment on column public.system_update_schedules.to_version is
  'Versão-alvo travada no momento de agendar; trocar o horário não a troca.';
comment on column public.system_update_schedules.deferred_reason is
  'Por que o despacho vencido foi adiado (identity_unconfirmed, compare_failed, run_in_progress, extension_preparing). Nulo quando nada o impede.';
comment on column public.system_update_schedules.reason is
  'Por que o agendamento foi dispensado sem rodar (update_now, customized, already_installed, author_revoked).';

-- Um só agendamento pendente por instalação: a garantia de banco contra dois PUT
-- simultâneos (o check da rota é só otimização, não exclusão mútua).
create unique index if not exists uniq_system_update_schedules_scheduled
  on public.system_update_schedules (status)
  where status = 'scheduled';

-- O heartbeat acha o agendamento do run pendente por `run_id` (para pular a
-- espera por uso); sem este índice a FK `on delete set null` também varreria a tabela.
create index if not exists system_update_schedules_run_id_idx
  on public.system_update_schedules (run_id)
  where run_id is not null;

-- ZERO POLICIES, DE PROPÓSITO — mesma decisão de `platform_config` (0341): a
-- linha não pertence a organização nenhuma, então não há predicado de tenant que
-- isole. RLS ligada sem policy = ninguém alcança pela REST; quem lê e escreve é o
-- service_role, que bypassa, e só do servidor.
alter table public.system_update_schedules enable row level security;

-- DUAS origens de grant: (A) o `alter default privileges ... on tables anon` do
-- baseline alcança toda tabela criada depois dele; (B) o grant que o Postgres dá
-- ao dono. Revogar de `anon` e `authenticated` fecha as duas; o `service_role` é
-- concedido por nome.
revoke all on public.system_update_schedules from anon, authenticated;
grant select, insert, update, delete on public.system_update_schedules to service_role;

drop trigger if exists trg_system_update_schedules_touch on public.system_update_schedules;
create trigger trg_system_update_schedules_touch
  before update on public.system_update_schedules
  for each row
  execute function public.fn_touch_updated_at();

-- O despacho atômico. Devolve `{outcome: none|dispatched|deferred|dismissed, ...}`:
--   none       — nenhum agendamento na janela de despacho (vencido há no máximo 30 min),
--                ou outro heartbeat já o travou;
--   dispatched — o run nasceu; traz `run_id`, `schedule_id`, `created_by`, `to_version`;
--   deferred   — o banco recusou o run; o agendamento segue `scheduled` com `deferred_reason`;
--   dismissed  — o autor do agendamento deixou de ser dono pleno da instalação
--                (`reason = author_revoked`); nenhum run nasce.
-- O TETO de 30 minutos acompanha `ATRASO_TOLERADO_MS` (lib/system/agendamento-contrato.ts):
-- os dois valores andam juntos. Vencido além dele, o agendamento segue `scheduled`
-- (o admin o vê como atrasado e troca o horário ou cancela); o heartbeat não o toca.
-- `security definer` + `search_path` fixo; execução só do service_role.
create or replace function public.fn_system_update_dispatch_schedule(p_from_version text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_s public.system_update_schedules%rowtype;
  v_run uuid;
  v_motivo text;
  v_constraint text;
begin
  select *
    into v_s
    from public.system_update_schedules
   where status = 'scheduled'
     and scheduled_at <= now()
     -- Teto de atraso: o mesmo `ATRASO_TOLERADO_MS` do TypeScript (30 min).
     and scheduled_at >= now() - interval '30 minutes'
   order by scheduled_at
   limit 1
     for update skip locked;

  if not found then
    return jsonb_build_object('outcome', 'none');
  end if;

  -- Quem agendou precisa seguir sendo dono pleno da instalação (mesmo molde de
  -- `fn_extensions_assert_actor`): agendamento de autor revogado, rebaixado a
  -- `support_readonly` ou apagado (`created_by` nulo) não vira run.
  if v_s.created_by is null or not exists (
    select 1
      from public.platform_admins
     where user_id = v_s.created_by
       and revoked_at is null
       and scope = 'full'
  ) then
    update public.system_update_schedules
       set status = 'dismissed',
           reason = 'author_revoked',
           resolved_at = now(),
           deferred_reason = null,
           deferred_at = null
     where id = v_s.id;
    return jsonb_build_object('outcome', 'dismissed', 'reason', 'author_revoked', 'schedule_id', v_s.id);
  end if;

  begin
    insert into public.system_update_runs (from_version, to_version, status, force_requested, requested_by)
    values (coalesce(p_from_version, ''), v_s.to_version, 'dispatched', false, v_s.created_by)
    returning id into v_run;
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      -- Só o índice de run em andamento (0090) é "já há atualização rodando";
      -- qualquer outra violação é defeito e sobe.
      if v_constraint = 'uniq_system_update_runs_dispatched' then
        v_motivo := 'run_in_progress';
      else
        raise;
      end if;
    when raise_exception then
      if sqlerrm = 'extension_preparation_in_progress' then
        v_motivo := 'extension_preparing';
      else
        raise;
      end if;
  end;

  if v_motivo is not null then
    update public.system_update_schedules
       set deferred_reason = v_motivo,
           deferred_at = now()
     where id = v_s.id
       and deferred_reason is distinct from v_motivo;
    return jsonb_build_object('outcome', 'deferred', 'reason', v_motivo, 'schedule_id', v_s.id);
  end if;

  update public.system_update_schedules
     set status = 'dispatched',
         run_id = v_run,
         deferred_reason = null,
         deferred_at = null,
         resolved_at = now()
   where id = v_s.id;

  return jsonb_build_object(
    'outcome', 'dispatched',
    'run_id', v_run,
    'schedule_id', v_s.id,
    'created_by', v_s.created_by,
    'to_version', v_s.to_version
  );
end;
$fn$;

comment on function public.fn_system_update_dispatch_schedule(text) is
  'Despacha o agendamento de atualização vencido há no máximo 30 min: trava (for update skip locked), dispensa o de autor sem escopo pleno (author_revoked), insere o run dispatched e marca o agendamento. A recusa do banco (23505 do índice de run em andamento, extension_preparation_in_progress) devolve deferred e mantém o agendamento. Chamada só pelo heartbeat do agente (service_role).';

revoke execute on function public.fn_system_update_dispatch_schedule(text) from public, anon, authenticated;
grant execute on function public.fn_system_update_dispatch_schedule(text) to service_role;

notify pgrst, 'reload schema';
