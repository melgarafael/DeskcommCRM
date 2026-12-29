-- manifest: **A leitura do atendimento segue quem atende.** `lead_notes`, `lead_state`, `cron_jobs`, `demandas` e `contact_field_proposals` seguem a visibilidade das conversas e dos negócios do contato; `automation_rule_runs` é lida de `manager` para cima; `job_queue`, `lead_state`, `lead_state_transitions` e `before_send_traces` dão à sessão só as colunas que as telas pedem; `outbound_copies`, `judge_alignment_pool` e `flywheel_judge_verdicts` são só do servidor.
--
-- A nota, o estado, o retorno agendado, a demanda e a sugestão de dado de um contato são lidos
-- por quem o atende: quem lê a organização inteira ou enxerga alguma conversa do contato. Estado,
-- retorno e demanda também são do trabalho de quem enxerga um negócio dele. A sugestão que nasceu
-- de uma conversa segue essa conversa. Contato pessoal é só de quem o marcou. As execuções de
-- automação são de manager para cima, o papel das rotas. Restritivas: a policy de organização
-- continua valendo.
do $leitura_do_atendimento$
declare
  v_tabela text;
  v_conversa constant text := $r$
    organization_id in (select s.organization_id from public.fn_conversation_scope() s where s.org_wide_read)
    or exists (select 1 from public.conversations c
                where c.contact_id = %1$I.contact_id and c.organization_id = %1$I.organization_id)$r$;
  v_negocio constant text := $r$
    or exists (select 1 from public.crm_leads l
                where l.contact_id = %1$I.contact_id and l.organization_id = %1$I.organization_id)$r$;
begin
  foreach v_tabela in array array['lead_notes', 'lead_state', 'cron_jobs', 'demandas'] loop
    execute format('drop policy if exists segue_o_atendimento_do_contato on public.%I', v_tabela);
    execute format(
      'create policy segue_o_atendimento_do_contato on public.%1$I as restrictive for select to authenticated
         using (contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()) and ('
      || v_conversa || case when v_tabela = 'lead_notes' then '' else v_negocio end || '))', v_tabela);
  end loop;

  drop policy if exists segue_o_atendimento_do_contato on public.contact_field_proposals;
  execute format(
    'create policy segue_o_atendimento_do_contato on public.%1$I as restrictive for select to authenticated
       using (case when conversation_id is not null then exists (
           select 1 from public.conversations c
            where c.id = %1$I.conversation_id and c.organization_id = %1$I.organization_id)
         else (' || v_conversa || ') end)', 'contact_field_proposals');

  drop policy if exists papel_da_rota_select on public.automation_rule_runs;
  create policy papel_da_rota_select on public.automation_rule_runs
    as restrictive for select to authenticated
    using ((select public.fn_is_platform_admin())
      or organization_id in (select o from public.fn_user_org_ids() o where public.fn_role_at_least(o, 'manager')));
end
$leitura_do_atendimento$;

-- A sessão lê destas tabelas só as colunas que as telas pedem, e nada de `outbound_copies`,
-- `judge_alignment_pool` e `flywheel_judge_verdicts`. Lista FECHADA: coluna nova que uma tela leia pela sessão precisa de
-- `grant select (<coluna>)` na migration dela e aqui. As policies de organização ficam de
-- propósito. Tudo num bloco só: o revoke e o grant entram juntos, sem intervalo sem leitura.
do $colunas_da_sessao$
begin
  revoke all on table public.outbound_copies, public.judge_alignment_pool, public.flywheel_judge_verdicts,
    public.job_queue, public.lead_state, public.lead_state_transitions, public.before_send_traces
    from public, anon, authenticated;
  grant select (id, organization_id, status) on public.job_queue to authenticated;
  grant select (organization_id, contact_id, next_action, next_action_seq, updated_at) on public.lead_state to authenticated;
  grant select (organization_id, to_stage, created_at) on public.lead_state_transitions to authenticated;
  grant select (id, organization_id, job_id, contact_id, vetoed_gate, vetoed_code, tipo_envio, created_at)
    on public.before_send_traces to authenticated;
  grant select, insert, update, delete on table public.outbound_copies, public.judge_alignment_pool,
    public.flywheel_judge_verdicts, public.job_queue, public.lead_state, public.lead_state_transitions,
    public.before_send_traces to service_role;
end
$colunas_da_sessao$;

notify pgrst, 'reload schema';
