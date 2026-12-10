-- manifest: `automation_rule_runs.last_seen_at` — o batimento da espera viva (#5278). Desde o #5099 a espera de uma regra para o mesmo evento é UMA linha: `created_at` é desde quando ela espera e `retry_at` é a próxima rechecagem. Sem uma coluna de batimento, a lista ordenada por `created_at` afunda a espera longa e ainda viva atrás de execuções novas. `last_seen_at` é atualizado na MESMA escrita da rechecagem; a coluna nasce sem DEFAULT (default `now()` reescreveria o histórico na aplicação) e o backfill copia `created_at` das linhas antigas. Espelho idempotente no apêndice do `baseline.sql`. Gate: app/api/v1/automation-rules/[id]/runs/route.test.ts e lib/automation/batimento-da-espera.test.ts.

alter table public.automation_rule_runs
  add column if not exists last_seen_at timestamptz;

-- Sem DEFAULT de propósito: `add column ... default now()` carimbaria o INSTANTE
-- da migration em todo o histórico, e uma execução de três meses atrás passaria
-- a parecer de agora. A linha antiga recebe o único valor que ela de fato
-- conhece: quando nasceu.
update public.automation_rule_runs
   set last_seen_at = created_at
 where last_seen_at is null;

comment on column public.automation_rule_runs.last_seen_at is
  'Quando esta linha foi vista pela última vez (#5278). Na espera consolidada (#5099), avança a cada rechecagem, junto com `retry_at` — created_at continua sendo desde quando a regra espera. Nas demais, o instante da execução. NULL só em base que ainda não aplicou esta migration (a leitura cai para created_at).';

-- A lista da regra passa a ordenar por esta coluna; o índice segue o filtro
-- dela (organization_id + rule_id) e o DESC do recorte.
create index if not exists idx_automation_rule_runs_rule_last_seen
  on public.automation_rule_runs (organization_id, rule_id, last_seen_at desc nulls last);

-- A timeline da organização (aba Atividade, `GET /automation-rules/runs`)
-- também ordena por esta coluna, sem filtro de regra: o índice acima não a
-- serve, e sem este ela ordenaria todas as execuções da organização a cada
-- carga da tela.
create index if not exists idx_automation_rule_runs_org_last_seen
  on public.automation_rule_runs (organization_id, last_seen_at desc nulls last);

notify pgrst, 'reload schema';
