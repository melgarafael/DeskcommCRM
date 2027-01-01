-- manifest: tipo opcional na tarefa (ligação, reunião, visita, e-mail, WhatsApp, proposta, outro), para filtrar e contar sem depender do texto do título; nulo nas tarefas existentes.
--
-- A tarefa só tinha título livre: cada pessoa escreve de um jeito, e não há como
-- saber quantas ligações ou visitas estão abertas. O título continua livre.

alter table public.crm_tasks add column if not exists task_type text;

-- A troca da CHECK vai num bloco só, igual ao apêndice do baseline: drop e add juntos.
do $tipo_da_tarefa$
begin
  alter table public.crm_tasks drop constraint if exists crm_tasks_task_type_check;
  alter table public.crm_tasks add constraint crm_tasks_task_type_check
    check (task_type in ('call', 'meeting', 'visit', 'email', 'whatsapp', 'proposal', 'other'));
end
$tipo_da_tarefa$;
