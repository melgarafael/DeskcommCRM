-- manifest: **Quem administra fica sabendo da conta trancada e do pico de senhas erradas, e o dono da conta também (#4743).** O gatilho de `auth_falhas_de_login` (9853) emite em `event_log`, uma vez por organização ativa da pessoa, `auth.login_trancado` quando a conta tranca e `auth.pico_de_falhas_de_login` quando a equipe soma mais de 20 senhas erradas em 10 minutos em contas diferentes (no máximo um por hora). Sem HTTP: quem avisa é o worker. Destrancar resolve o aviso da Central. `agent_inbox_items.kind` ganha `conta_de_login_trancada` e `pico_de_falhas_de_login`. `auth_dispositivos_conhecidos` guarda o hash do cookie de cada navegador em que a pessoa já entrou, para o e-mail de dispositivo novo. Índice em `api_audit_log` pelo hash do e-mail, para a lista de acessos. `emit_event` reserva os dois eventos ao servidor.

alter table public.auth_falhas_de_login
  add column if not exists dono_avisado_em timestamptz;

create table if not exists public.auth_dispositivos_conhecidos (
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  primeiro_acesso_em timestamptz not null default now(),
  ultimo_acesso_em timestamptz not null default now(),
  primary key (user_id, token_hash)
);

comment on table public.auth_dispositivos_conhecidos is
  'Navegadores em que a pessoa já entrou, pelo hash do cookie. Da pessoa, não do tenant: RLS ligada sem policy; só o servidor lê, escreve e apaga.';

alter table public.auth_dispositivos_conhecidos enable row level security;
revoke all on table public.auth_dispositivos_conhecidos from public, anon, authenticated;
grant select, insert, update, delete on table public.auth_dispositivos_conhecidos to service_role;

create index if not exists api_audit_log_email_hash_idx
  on public.api_audit_log ((metadata->>'email_hash'), created_at desc)
  where metadata->>'email_hash' is not null;

alter table public.agent_inbox_items
  drop constraint if exists agent_inbox_items_kind_check;
alter table public.agent_inbox_items
  add constraint agent_inbox_items_kind_check check (kind in (
    'appointment_outcome_required',
    'appointment_recovery_review',
    'qr_rescan',
    'routing_unassigned',
    'job_dead',
    'event_dead',
    'budget_exceeded',
    'handoff',
    'promotion_review',
    'judge_unaligned',
    'followup_dead',
    'snooze_expired',
    'next_action_ambiguous',
    'risk_backlog_seeded',
    'reactivation_expired',
    'capabilities_missing',
    'message_send_stuck',
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    'promise_unfulfilled',
    'contact_proposal_expired',
    'budget_warning',
    'conhecimento_nao_indexado',
    'voice_call_missed',
    'case_stale',
    'aviso_de_caso_nao_entregue',
    'followup_sem_agente',
    'canal_mudo_sem_numero',
    'proposal_expired_notice',
    'proposal_acceptance_rate_drop',
    'proposal_promised_not_created',
    'proposta_travada',
    'proposta_pronta_para_revisao',
    'org_reativada',
    'jev_pedido_de_humano',
    'jev_parar_de_receber',
    'canal_pausado',
    'cobranca',
    'email_de_login_trocado',
    'task_due',
    'task_overdue',
    'recuperacao_da_queda',
    'cliente_sem_resposta_na_queda',
    'assinatura_desconectada',
    'channel_template_review_direct',
    'routing_ia_wait_expired',
    'followup_descartado',
    'pagamento_do_cliente',
    'conta_de_recebimento',
    'conta_de_login_trancada',
    'pico_de_falhas_de_login',
    'other'
  ));

create or replace function public.fn_avisar_falhas_de_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_falhas integer;
  v_contas integer;
begin
  if tg_op = 'DELETE' then
    if old.trancada_em is not null and old.user_id is not null then
      update public.agent_inbox_items i
         set status = 'resolved', resolved_at = now()
        from public.user_organizations uo
       where uo.user_id = old.user_id
         and i.organization_id = uo.organization_id
         and i.kind = 'conta_de_login_trancada'
         and i.ref_id = uo.id
         and i.status = 'open';
    end if;
    return old;
  end if;

  if new.user_id is null then
    return new;
  end if;

  for v_org in
    select uo.organization_id from public.user_organizations uo
     where uo.user_id = new.user_id and uo.revoked_at is null
     order by uo.organization_id
  loop
    if new.trancada_em is not null and old.trancada_em is null then
      insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
      values (v_org, 'auth.login_trancado', 'user', new.user_id,
              jsonb_build_object('trancada_em', new.trancada_em));
    end if;

    select coalesce(sum(c.n), 0), count(*) into v_falhas, v_contas
      from (
        select greatest(
                 (select count(*) from unnest(f.falhas_na_tela) x where x > now() - interval '10 minutes'),
                 (select count(*) from unnest(f.falhas_no_servico) x where x > now() - interval '10 minutes')) as n
          from public.user_organizations m
          join public.auth_falhas_de_login f on f.user_id = m.user_id
         where m.organization_id = v_org
           and m.revoked_at is null
           and f.atualizada_em > now() - interval '10 minutes'
      ) c
     where c.n > 0;

    if v_falhas > 20 and v_contas > 1 then
      perform pg_advisory_xact_lock(hashtextextended('pico_de_falhas_de_login:' || v_org::text, 0));
      if not exists (
        select 1 from public.event_log e
         where e.organization_id = v_org
           and e.event_type = 'auth.pico_de_falhas_de_login'
           and e.created_at > now() - interval '1 hour'
      ) then
        insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload)
        values (v_org, 'auth.pico_de_falhas_de_login', 'organization', v_org,
                jsonb_build_object('falhas', v_falhas, 'contas', v_contas));
      end if;
    end if;
  end loop;

  return new;
exception when others then
  raise warning 'aviso de falha de login: %', sqlerrm;
  return coalesce(new, old);
end;
$$;

revoke execute on function public.fn_avisar_falhas_de_login() from public, anon, authenticated;

drop trigger if exists trg_avisar_falhas_de_login on public.auth_falhas_de_login;
create trigger trg_avisar_falhas_de_login
  after delete or update of falhas_na_tela, falhas_no_servico, trancada_em
  on public.auth_falhas_de_login
  for each row execute function public.fn_avisar_falhas_de_login();

CREATE OR REPLACE FUNCTION public.emit_event(p_event_type text, p_entity_kind text, p_entity_id uuid, p_payload jsonb DEFAULT '{}'::jsonb, p_metadata jsonb DEFAULT '{}'::jsonb, p_organization_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_event_id uuid;
  v_contact uuid;
  v_origin jsonb;
begin
  -- message.received nasce somente do INSERT inbound interno. Um chamador
  -- público não pode reapresentar uma mensagem existente como evento novo.
  -- `ai.case_opened`/`ai.case_closed` entram pela mesma razão (0279): o caso é
  -- do motor, e um evento de caso forjado por login move o funil e acorda o
  -- agente em nome de uma decisão que ninguém tomou.
  -- `contact.birthday` entra pela 0551: só o cron (`contact-birthdays`, sem
  -- sessão) o emite, e a partir desta migration ele alcança a origem e manda
  -- WhatsApp de verdade — forjado por login, seria envio em nome de um
  -- aniversário que ninguém fez.
  -- `contact.phone_added` entra pela 0670, pela mesma razão do aniversário:
  -- quem o emite é o servidor (o PATCH de contatos, com a chave de serviço,
  -- depois de gravar o número), e ele alcança a origem e manda WhatsApp.
  -- `lead.date_field_due` entra pela 0743, como o aniversário: quem o emite é
  -- só o cron `lead-date-field-due` (sem sessão), e a partir dela ele alcança a
  -- origem e manda WhatsApp.
  -- `lead.stage_stale` entra pela 9206, pela mesma razão do gatilho de data do
  -- funil: quem o emite é só a varredura `lead-time-triggers` (sem sessão), e
  -- a partir dela ele alcança a origem e manda WhatsApp — forjado por login,
  -- seria envio em nome de uma etapa que ninguém parou.
  -- `lead.score_band_changed` entra pela 9744, pela mesma razão: quem o emite é
  -- só o escritor da nota (`lib/leads/score-writer.ts`, pelo servidor, com a
  -- chave de serviço), depois de gravar uma faixa nova — e o tipo dispara
  -- automação que manda mensagem ao cliente. Forjado por login, seria envio em
  -- nome de uma mudança de faixa que ninguém mediu.
  -- Revogação do turno é fato da tomada nativa, nunca um pedido do login.
  -- `conversation.closed` entra pela 9212: quem o emite é o gatilho do
  -- encerramento (o servidor), e a partir dele uma automação reage ao
  -- atendimento encerrado e manda mensagem ao cliente — forjado por login,
  -- seria mensagem em nome de um encerramento que ninguém fez.
  -- `ai.case_updated` entra pela 9240: quem o emite é o servidor, na mesma
  -- transação da resposta do cliente, e ele manda WhatsApp à equipe com um
  -- comando preso àquela atualização — forjado por login, seria um ciclo de
  -- atendimento que ninguém abriu.
  -- `satisfaction.rated` entra pela 9637, como o encerramento (9212) e o
  -- aniversário (0551): quem o emite é o servidor, na mesma transação que
  -- gravou a nota, e o tipo dispara automação que manda mensagem ao cliente —
  -- então ele não é um pedido que a sessão faz.
  -- `pagamento.*` entra pela 9837: quem o emite é o servidor, depois de ler a
  -- cobrança no gateway — forjado por login, seria "pago" sem dinheiro.
  if auth.uid() is not null and p_event_type in (
    'pagamento.pago','pagamento.a_conferir','pagamento.cancelado',
    'auth.login_trancado','auth.pico_de_falhas_de_login',
    'pagamento.link_enviado','pagamento.expirado','pagamento.estornado',
    'message.received','appointment.outcome_confirmed',
    'ai.case_opened','ai.case_closed','ai.case_updated','contact.birthday','contact.phone_added',
    'lead.date_field_due','lead.stage_stale','lead.score_band_changed','conversation.autonomous_turn_revoked',
    'conversation.closed','satisfaction.rated'
  ) then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Desfecho e responsável do negócio só nascem do gatilho de `crm_leads`
  -- (`fn_emit_event_on_lead_change`), quando a linha muda de fato. Nenhum
  -- emissor do app os pede por RPC; os consumidores produzem efeito real
  -- (push, webhook de saída, conversão de anúncio).
  if auth.uid() is not null
     and p_event_type in ('lead.won','lead.lost','lead.reopened','lead.assigned')
     and coalesce(current_setting('deskcomm.desfecho_pelo_negocio', true), '') <> 'on' then
    raise exception 'reserved_message_received' using errcode='42501';
  end if;
  -- Estes campos autorizam efeitos operacionais; não são payload público.
  if auth.uid() is not null and (
    coalesce(p_payload,'{}'::jsonb) ?| array['service_origin','service_boundary']
    or coalesce(p_metadata,'{}'::jsonb) ?| array['service_origin','service_boundary']
  ) then raise exception 'reserved_service_origin' using errcode='42501'; end if;
  v_org_id := coalesce(p_organization_id, (public.fn_support_context()->>'organization_id')::uuid);
  if v_org_id is null then
    select organization_id into v_org_id
      from public.user_organizations
      where user_id = auth.uid() and revoked_at is null
      limit 1;
  end if;
  if v_org_id is null then
    raise exception 'emit_event: organization_id obrigatorio';
  end if;

  if auth.uid() is not null
     and not public.fn_role_at_least(v_org_id, 'viewer') then
    raise exception 'caller_not_authorized_for_org'
      using hint = 'emit_event: caller must be an active member of the organization';
  end if;

  if not public.fn_support_write_allowed(v_org_id) then raise exception 'support_readonly' using errcode='42501'; end if;

  -- A ORIGEM E RESERVADA AO SERVIDOR — ENTAO O SERVIDOR TEM DE ESCREVE-LA.
  --
  -- O bloco acima recusa `service_origin` vindo de chamador autenticado (42501,
  -- e com razao: e o campo que AUTORIZA efeito operacional, nao payload
  -- publico). So que ninguem o escrevia no lugar dele. Efeito medido: quem move
  -- o negocio pela IA carimba a origem no servidor (`agent-stage-sync`,
  -- `appointment-stage-move`, `handoff-stage-move`) e o follow-up nasce; quem
  -- move PELO QUADRO — o operador, pela rota HTTP autenticada — emitia um
  -- evento SEM origem, `fn_service_event_origin` caia no `service_stale` final
  -- (40001), `serviceForEvent` engolia como `stale_origin` e o follow-up nunca
  -- nascia. Sem erro em lugar nenhum: o gatilho de etapa era inalcancavel pelo
  -- caminho que o produto oferece na tela.
  --
  -- O retrato e tirado AQUI, no instante da emissao, que e exatamente a
  -- semantica de procedencia que a 0223 quer: "quando este evento nasceu, o
  -- atendimento estava assim". A resolucao do contato vem da mesma tabela de
  -- `fn_service_event_contact` — se ela nao souber resolver o tipo, nao ha o que
  -- carimbar e o evento segue sem origem, como antes.
  if not (coalesce(p_payload,'{}'::jsonb) ? 'service_origin')
     and not (coalesce(p_metadata,'{}'::jsonb) ? 'service_origin') then
    select f.contact_id into v_contact
      from public.fn_service_event_contact(v_org_id, p_event_type, p_entity_kind, p_entity_id) f;
    if v_contact is not null
       and exists(select 1 from public.contacts
                   where organization_id=v_org_id and id=v_contact
                     and not is_anonymized and is_merged_into is null) then
      v_origin := jsonb_build_object('kind','command',
        'observed', public.fn_service_observe_command(v_org_id, v_contact));
    end if;
  end if;

  insert into public.event_log
    (organization_id, event_type, entity_kind, entity_id, payload, metadata)
  values
    (v_org_id, p_event_type, p_entity_kind, p_entity_id,
     coalesce(p_payload, '{}'::jsonb)
       || case when v_origin is null then '{}'::jsonb else jsonb_build_object('service_origin', v_origin) end,
     coalesce(p_metadata, '{}'::jsonb)
       || jsonb_build_object('emitted_at', extract(epoch from now())))
  returning id into v_event_id;

  return v_event_id;
end $function$;
revoke execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) from public, anon;
grant  execute on function public.emit_event(text, text, uuid, jsonb, jsonb, uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
