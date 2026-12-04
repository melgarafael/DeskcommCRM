-- manifest: `crm_tasks` ganha `followup_enrollment_id` (FK para `followup_enrollments`, on delete set null) e `followup_node_id` — o vínculo da tarefa criada pelo nó `internal_task` com a execução e o nó do fluxo que a criou (#5345, PR #5401 de @webtecnica). Aditiva, nula, sem backfill: tarefa antiga e tarefa avulsa ficam com as duas colunas nulas, e a condição `task_status` responde FALSO quando não acha a tarefa.
-- ---- vínculo da tarefa com a execução do fluxo (issue #5345) ----
--
-- O nó `internal_task` cria a tarefa e o fluxo não tinha como saber se ela foi
-- concluída: a mensagem do dia 6 saía mesmo quando a ligação do dia 3
-- aconteceu. A condição nova (`task_status`, em `lib/followup/graph-schema.ts`)
-- pergunta pelo status da tarefa que ESTE fluxo criou, e para isso a linha
-- precisa dizer de qual execução e de qual nó veio.
--
-- FK, não texto (anti-patterns 1 e 4 do CLAUDE.md): a execução é uma linha de
-- `followup_enrollments`, e a busca é por igualdade. `on delete set null`: a
-- tarefa é trabalho de uma pessoa e sobrevive à execução que a criou — perde
-- só o vínculo, e a condição responde FALSO para ela.
--
-- `followup_node_id` é o id do nó DENTRO do grafo (jsonb da versão do fluxo),
-- não uma linha: não há tabela para apontar.
--
-- `source_kind` (migration 0464) NÃO é tocado aqui: o emissor grava `followup`
-- pela constante de `lib/tarefas/vocabulario-de-origem.ts`.
--
-- As duas colunas nascem nulas e NÃO há backfill: tarefa antiga não tem vínculo
-- verdadeiro para inventar.

alter table public.crm_tasks
  add column if not exists followup_enrollment_id uuid
    references public.followup_enrollments(id) on delete set null,
  add column if not exists followup_node_id text;

comment on column public.crm_tasks.followup_enrollment_id is
  'Execução do fluxo de follow-up que criou a tarefa pelo nó internal_task (#5345). Nulo = tarefa sem origem de fluxo, ou execução já apagada.';
comment on column public.crm_tasks.followup_node_id is
  'Id do nó internal_task, dentro do grafo do fluxo, que criou a tarefa (#5345). Nulo nas tarefas sem origem de fluxo.';

create index if not exists crm_tasks_followup_enrollment_idx
  on public.crm_tasks (organization_id, followup_enrollment_id, followup_node_id)
  where followup_enrollment_id is not null;
