-- Renumerada de 9514: um PR aberto já reivindica esse número.
-- manifest: `crm_tasks` ganha `source_kind`/`source_ref` — o vínculo da tarefa criada pelo nó `internal_task` com a inscrição e o nó do fluxo que a criou (#5345). Aditiva, nula, sem backfill: tarefa antiga e tarefa avulsa continuam com as duas colunas nulas, e a condição nova do fluxo responde FALSO quando não acha a tarefa.
-- ---- vínculo da tarefa com a execução do fluxo (issue #5345) ----
--
-- O nó `internal_task` cria a tarefa e o fluxo não tinha como saber se ela foi
-- concluída: a mensagem do dia 6 saía mesmo quando a ligação do dia 3
-- aconteceu. A condição nova (`task_status`, em `lib/followup/graph-schema.ts`)
-- pergunta pelo status da tarefa que ESTE fluxo criou, e para isso a linha
-- precisa dizer de onde veio.
--
-- `source_kind` é vocabulário ABERTO (sem CHECK — doutrina de Migrations do
-- CLAUDE.md): `followup` é o valor do nó `internal_task`; nulo = tarefa criada
-- à mão ou por outro caminho. `source_ref` guarda `<enrollment_id>:<node_id>`.
--
-- As duas colunas nascem nulas e NÃO há backfill: tarefa antiga não tem vínculo
-- verdadeiro para inventar, e a condição responde FALSO para ela — ausência não
-- autoriza envio (a mesma doutrina de `lead_date`).

alter table public.crm_tasks
  add column if not exists source_kind text,
  add column if not exists source_ref text;

comment on column public.crm_tasks.source_kind is
  'De onde a tarefa nasceu. followup = nó internal_task de um fluxo (#5345). Nulo = criada à mão ou por outro caminho.';
comment on column public.crm_tasks.source_ref is
  'Vínculo com a execução do fluxo: <enrollment_id>:<node_id> (#5345). Nulo nas tarefas sem origem de fluxo.';

create index if not exists crm_tasks_source_ref_idx
  on public.crm_tasks (organization_id, source_kind, source_ref)
  where source_ref is not null;
