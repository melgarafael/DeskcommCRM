-- manifest: Teto de notas de voz escolhidas pelo agente por conversa em 24 horas (`ai_agent_versions.voz_max_por_conversa`, nulo = sem teto, coberto pela trava da versão publicada) e o motivo de cada nota (`llm_calls.motivo_da_voz`, lista fechada) (#4228).

alter table public.ai_agent_versions
  add column if not exists voz_max_por_conversa integer;

alter table public.llm_calls
  add column if not exists motivo_da_voz text;

do $teto_e_motivo_da_voz$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_agent_versions_voz_max_por_conversa_check') then
    alter table public.ai_agent_versions add constraint ai_agent_versions_voz_max_por_conversa_check
      check (voz_max_por_conversa is null or voz_max_por_conversa between 1 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'llm_calls_motivo_da_voz_check') then
    alter table public.llm_calls add constraint llm_calls_motivo_da_voz_check
      check (motivo_da_voz in ('espelho', 'sempre', 'pedido_do_cliente', 'escolha_do_agente'));
  end if;
end
$teto_e_motivo_da_voz$;

comment on column public.ai_agent_versions.voz_max_por_conversa is
  'Quantas notas de voz o agente pode escolher mandar por conversa em 24 horas (voz_quando = agente_decide). Nulo = sem teto. Espelho, sempre e pedido do cliente não contam.';
comment on column public.llm_calls.motivo_da_voz is
  'Por que a nota de voz saiu (espelho, sempre, pedido_do_cliente, escolha_do_agente). Nulo em chamada que não é nota de voz enviada, na prévia da tela e nas linhas de antes desta coluna.';

create or replace function fn_ai_agent_version_content_immutable() returns trigger
language plpgsql set search_path = '' as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.credential_id          is distinct from old.credential_id
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.handoff_legal_enabled  is distinct from old.handoff_legal_enabled
    or new.followup               is distinct from old.followup
    or new.multimodal_input       is distinct from old.multimodal_input
    or new.video_frames_enabled   is distinct from old.video_frames_enabled
    or new.image_vision_enabled   is distinct from old.image_vision_enabled
    or new.split_messages         is distinct from old.split_messages
    or new.split_max_chars        is distinct from old.split_max_chars
    or new.cases_enabled          is distinct from old.cases_enabled
    or new.operator_enabled       is distinct from old.operator_enabled
    or new.operator_model         is distinct from old.operator_model
    or new.operator_tool_ids      is distinct from old.operator_tool_ids
    or new.pipeline_ids           is distinct from old.pipeline_ids
    or new.knowledge_source_ids   is distinct from old.knowledge_source_ids
    or new.skill_names            is distinct from old.skill_names
    or new.proposal_ai_draft_enabled is distinct from old.proposal_ai_draft_enabled
    or new.inbound_debounce_ms    is distinct from old.inbound_debounce_ms
    or new.reply_min_interval_ms  is distinct from old.reply_min_interval_ms
    or new.voz_enabled            is distinct from old.voz_enabled
    or new.voz_quando             is distinct from old.voz_quando
    or new.voz_max_por_conversa   is distinct from old.voz_max_por_conversa
    or new.reserve_provider       is distinct from old.reserve_provider
    or new.reserve_model          is distinct from old.reserve_model
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

notify pgrst, 'reload schema';
