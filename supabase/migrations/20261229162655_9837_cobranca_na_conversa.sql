-- manifest: **A cobrança do cliente final na conversa ganha o contrato de banco da Entrega 1 (ADR-0009, spec de 16/12 §8.3).** `pagamento_recebimentos` passa a guardar contato, conta que criou, descrição, instrumento, referência, vencimento, link e código Pix, autor, prova e motivo de conferência, com os estados `criando` e `a_conferir`. Anonimizar OU apagar o contato redige descrição, link e código. Os eventos `pagamento.*` são do servidor e a Central ganha dois avisos. Colunas novas anuláveis ou com padrão: a imagem anterior continua gravando.
--
-- A sessão segue só lendo (invariante da 9312). O vocabulário tem par no
-- TypeScript em `lib/pagamentos/vocabulario.ts`.

alter table public.pagamento_recebimentos
  add column if not exists contact_id uuid,
  add column if not exists gateway_id uuid,
  add column if not exists descricao text,
  add column if not exists instrumento text,
  add column if not exists referencia text,
  add column if not exists vence_em date,
  add column if not exists link_url text,
  add column if not exists pix_copia_e_cola text,
  add column if not exists provedor_ref text,
  add column if not exists origem text not null default 'pessoa',
  add column if not exists criado_por_user_id uuid,
  add column if not exists chave_de_idempotencia text,
  add column if not exists ao_pagar text not null default 'ganhar_negocio',
  add column if not exists valor_pago_cents bigint,
  add column if not exists prova text,
  add column if not exists conferir_motivo text,
  add column if not exists enviado_em timestamptz,
  add column if not exists conferida_em timestamptz,
  add column if not exists cancelada_por_user_id uuid,
  add column if not exists cancelada_em timestamptz;

do $situacoes_do_recebimento$
begin
  alter table public.pagamento_recebimentos
    drop constraint if exists pagamento_recebimentos_status_check;
  alter table public.pagamento_recebimentos
    add constraint pagamento_recebimentos_status_check check (
      status = any (array['pendente', 'paga', 'expirada', 'cancelada', 'estornada', 'criando', 'a_conferir']::text[])
    );
end
$situacoes_do_recebimento$;

do $recebimento_datado$
begin
  alter table public.pagamento_recebimentos
    drop constraint if exists pagamento_recebimentos_pago_datado_check;
  -- `pago_em` acompanha todo estado em que houve dinheiro. `estornada` fica
  -- livre: ninguém a escreve ainda.
  alter table public.pagamento_recebimentos
    add constraint pagamento_recebimentos_pago_datado_check check (
      status = 'estornada' or (status in ('paga', 'a_conferir')) = (pago_em is not null)
    );
end
$recebimento_datado$;

-- A hora do último aviso autêntico: é a prova de que o aviso cadastrado à mão funciona.
alter table public.organization_payment_gateways
  add column if not exists ultimo_aviso_em timestamptz;

do $formas_da_cobranca$
begin
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_contato_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_contato_fk
      foreign key (contact_id) references public.contacts(id) on delete set null;
  end if;
  -- Composta: a cobrança não aponta para a conta de outra empresa nem por erro.
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_conta_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_conta_fk
      foreign key (organization_id, gateway_id)
      references public.organization_payment_gateways(organization_id, id) on delete set null (gateway_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_criador_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_criador_fk
      foreign key (criado_por_user_id) references auth.users(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_cancelador_fk') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_cancelador_fk
      foreign key (cancelada_por_user_id) references auth.users(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_origem_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_origem_check
      check (origem = any (array['pessoa', 'ia']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_ao_pagar_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_ao_pagar_check
      check (ao_pagar = any (array['ganhar_negocio', 'so_registrar']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_prova_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_prova_check
      check (prova = any (array['conferido_no_gateway', 'aviso_sem_conferencia', 'baixa_manual']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_conferir_motivo_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_conferir_motivo_check
      check (conferir_motivo = any (array['a_menor', 'a_maior', 'fora_do_prazo', 'em_dobro']::text[]));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pagamento_recebimentos_textos_check') then
    alter table public.pagamento_recebimentos add constraint pagamento_recebimentos_textos_check
      check (
        (descricao is null or char_length(descricao) <= 200)
        and (referencia is null or referencia ~ '^[A-Za-z0-9]{1,25}$')
        and (link_url is null or link_url ~ '^https?://')
        and (valor_pago_cents is null or valor_pago_cents >= 0)
      );
  end if;
end
$formas_da_cobranca$;

create unique index if not exists pagamento_recebimentos_idempotencia_uniq
  on public.pagamento_recebimentos (organization_id, chave_de_idempotencia)
  where chave_de_idempotencia is not null;
create unique index if not exists pagamento_recebimentos_referencia_uniq
  on public.pagamento_recebimentos (organization_id, referencia)
  where referencia is not null;
create unique index if not exists pagamento_recebimentos_provedor_ref_uniq
  on public.pagamento_recebimentos (gateway_id, provedor_ref)
  where provedor_ref is not null;
create index if not exists pagamento_recebimentos_contato_idx
  on public.pagamento_recebimentos (organization_id, contact_id, created_at desc);
create index if not exists pagamento_recebimentos_a_reler_idx
  on public.pagamento_recebimentos (gateway_id, conferida_em nulls first)
  where gateway_id is not null and status in ('criando', 'pendente', 'a_conferir', 'cancelada');

-- As linhas de antes: o contato vem da conversa que ainda existe, e o "pago" de
-- então foi o aviso, sem leitura no gateway.
update public.pagamento_recebimentos r
   set contact_id = c.contact_id
  from public.conversations c
  join public.contacts k on k.id = c.contact_id and not k.is_anonymized
 where r.contact_id is null and c.id = r.conversation_id and c.organization_id = r.organization_id;
update public.pagamento_recebimentos
   set prova = 'aviso_sem_conferencia'
 where status = 'paga' and prova is null and gateway_id is null;

do $comentarios_da_cobranca$
begin
  if to_regclass('public.pagamento_recebimentos') is not null then
    comment on table public.pagamento_recebimentos is
      'A cobrança do CLIENTE FINAL na conversa (ADR-0009). `gateway_id` nulo = modo manual (o aviso prova a origem com o segredo deste recebimento); preenchido = criada na conta da empresa e conferida lá. Só o servidor escreve. Guarda descrição, link e código, redigidos ao anonimizar ou apagar o contato; NUNCA CPF, e-mail, nome ou telefone do pagador.';
    comment on column public.pagamento_recebimentos.status is
      'criando → pendente → paga | a_conferir | cancelada | expirada | estornada. Toda transição é compare-and-set: só quem vence a escrita dispara efeito. a_conferir = o dinheiro chegou e não bate (ver conferir_motivo).';
    comment on column public.pagamento_recebimentos.provedor_ref is
      'Id do que o CRM CRIOU no gateway. external_id segue sendo o pagamento que confirmou.';
    comment on column public.pagamento_recebimentos.referencia is
      'Código curto do CRM, enviado ao gateway como referência externa: é por ele que uma criação sem resposta é reencontrada.';
    comment on column public.pagamento_recebimentos.prova is
      'conferido_no_gateway (releitura com a credencial da conta) | aviso_sem_conferencia (modo manual) | baixa_manual.';
  end if;
end
$comentarios_da_cobranca$;

-- ─── LGPD: anonimizar E apagar o contato redigem do mesmo jeito ─────────────
-- Descrição, link e código saem. Valor, datas e ids do gateway ficam: sem eles a
-- cobrança ainda aberta não poderia mais ser conferida.
create or replace function public.fn_recebimentos_do_contato_redigidos()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.is_anonymized and not coalesce(old.is_anonymized, false)) then
    update public.pagamento_recebimentos
       set descricao = null, link_url = null, pix_copia_e_cola = null, updated_at = now()
     where organization_id = old.organization_id
       and contact_id = old.id;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return null;
end;
$$;
revoke execute on function public.fn_recebimentos_do_contato_redigidos() from public, anon, authenticated;

drop trigger if exists trg_recebimentos_do_contato_anonimizado on public.contacts;
create trigger trg_recebimentos_do_contato_anonimizado
  after update of is_anonymized on public.contacts
  for each row execute function public.fn_recebimentos_do_contato_redigidos();
-- BEFORE: depois do DELETE a FK já soltou o contato e ninguém acharia as linhas.
drop trigger if exists trg_recebimentos_do_contato_apagado on public.contacts;
create trigger trg_recebimentos_do_contato_apagado
  before delete on public.contacts
  for each row execute function public.fn_recebimentos_do_contato_redigidos();

notify pgrst, 'reload schema';

-- ─── Só na migration: o baseline edita estas três peças no bloco de origem ──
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
    'other'
  ));

create or replace function public.fn_service_event_contact(p_org uuid,p_event_type text,p_entity_kind text,p_entity_id uuid)
returns table(contact_id uuid,suportado boolean) language plpgsql stable security definer set search_path=public as $$
begin
 if p_event_type in ('lead.created','lead.stage_changed','lead.tag_added','lead.date_field_due','lead.stage_stale','lead.score_band_changed') and p_entity_kind='crm_lead' then
   return query select (select l.contact_id from public.crm_leads l where l.organization_id=p_org and l.id=p_entity_id),true;
 elsif p_event_type in ('lead.won','lead.lost') and p_entity_kind in ('crm_lead','lead') then
   return query select (select l.contact_id from public.crm_leads l where l.organization_id=p_org and l.id=p_entity_id),true;
 elsif p_event_type in ('contact.tag_added','contact.birthday','contact.phone_added','satisfaction.rated','pagamento.pago','pagamento.a_conferir','pagamento.cancelado') and p_entity_kind='contact' then
   return query select (select c.id from public.contacts c where c.organization_id=p_org and c.id=p_entity_id),true;
 elsif p_event_type in ('appointment.created','appointment.confirmed','appointment.rescheduled','appointment.cancelled','appointment.completed','appointment.no_show') and p_entity_kind='calendar_appointment' then
   return query select (select a.contact_id from public.calendar_appointments a where a.organization_id=p_org and a.id=p_entity_id),true;
 else
   return query select null::uuid,false;
 end if;
end $$;
revoke all on function public.fn_service_event_contact(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.fn_service_event_contact(uuid,text,text,uuid) to service_role;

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
