-- manifest: **O gatilho "a faixa da nota de chance de compra mudou" (`lead.score_band_changed`, entidade `crm_lead`) passa a alcançar a origem do atendimento (#5354).** O escritor da nota (`lib/leads/score-writer.ts`) emitia o evento com `insert into event_log` direto, sem `service_origin`, e o par `(lead.score_band_changed, crm_lead)` não estava na tabela única `(tipo, entidade) → contato` que as duas pontas leem (`fn_service_event_contact`). Resultado medido: o `emit_event` não carimbava a origem e `fn_service_event_origin` recusava com `service_event_origin_unsupported` (`PT409`), `serviceForEvent` devolvia `null` e `serviceForAutomation` lançava `StaleServiceBoundaryError` — uma regra "virou quente → mandar WhatsApp" terminava `failed`/`service_boundary_stale` sem enviar nada. Esta migration acrescenta `'lead.score_band_changed'` à lista `crm_lead` de `fn_service_event_contact`, ao lado de `lead.created/stage_changed/tag_added/date_field_due/stage_stale` e do ramo `lead.won/lost`; nenhum par existente é afrouxado e o `else` segue `suportado=false`. O `emit_event` entra inteiro (o corpo da última definição, 9637) e ganha `'lead.score_band_changed'` na lista de tipos reservados ao servidor, como `lead.date_field_due` (0743) e `lead.stage_stale` (9206): só o servidor, sem sessão, o emite, e o tipo dispara automação que manda mensagem ao cliente. A emissão passa a ser por `select public.emit_event(...)` no escritor — o carimbo da origem é do banco, não inventado em TypeScript. Sem tabela, coluna nem dado novo. Idempotente (`create or replace`); espelho idêntico no apêndice do `supabase/baseline.sql`, imediatamente antes da cascata da 9243 e da VARREDURA anon (0116); `MANIFEST.md` é histórico e não recebe linha.
--
-- 9744 — O GATILHO DA FAIXA DA NOTA ALCANÇA A ORIGEM (#5354)
--
-- ─── O defeito ──────────────────────────────────────────────────────────────
--
-- O gatilho "a faixa da nota de chance de compra mudou" (`lead.score_band_changed`)
-- é emitido por `lib/leads/score-writer.ts` depois de gravar uma faixa nova, com
-- `entity_kind='crm_lead'` e sem `service_origin` — pela razão certa: origem é
-- campo reservado ao SERVIDOR, e é ele que tem de escrevê-la.
--
-- As duas pontas que escrevem e leem essa origem consultam a MESMA tabela de
-- pares `(tipo, entidade) → contato`, `fn_service_event_contact`:
--
--   * o carimbo do `emit_event` (a resolução que vira `service_origin` no
--     instante da emissão) — sem o par, o evento nasce SEM origem;
--   * a resolução de `fn_service_event_origin` — sem o par, levanta
--     `service_event_origin_unsupported` (`PT409`).
--
-- Como o par `(lead.score_band_changed, crm_lead)` não estava em nenhuma das
-- listas, o evento nascia sem origem E a resolução o recusava — não havia
-- caminho. `PT409` é engolido por `serviceForEvent` como origem obsoleta,
-- `serviceForAutomation` lançava `StaleServiceBoundaryError`, e a ação de envio
-- terminava `failed`/`service_boundary_stale`, sem erro em lugar nenhum. Junto
-- disso, o escritor usava `insert into event_log` direto, que pula o carimbo
-- mesmo quando o par existe — a emissão passa a ser por `select public.emit_event(...)`.
--
-- ─── O desenho ──────────────────────────────────────────────────────────────
--
-- A definição abaixo parte da ÚLTIMA de `fn_service_event_contact` (9642, que
-- já mantém `lead.stage_stale` da 9206 e `lead.won/lost` da 9470), e o
-- `emit_event` é o corpo inteiro da última definição (9637). Partir de uma
-- versão anterior desfaria consertos de origem já medidos.
--
-- O conserto em `fn_service_event_contact` é UMA linha: `lead.score_band_changed`
-- entra na lista de tipos que a função já resolvia para `entity_kind='crm_lead'`.
-- A entidade continua resolvendo o contato por `crm_leads.contact_id` — nenhuma
-- coluna, nenhuma tabela, nenhum ramo novo, nenhum par afrouxado: tipo fora da
-- lista continua `unsupported`, `entity_kind` incompatível continua
-- `unsupported`, e a resolução continua filtrada por organização.
--
-- O `emit_event` entra inteiro porque o corpo não pode ser remontado por patch:
-- qualquer linha perdida aqui afrouxaria o carimbo de TODO evento. A única
-- diferença em relação à 9637 é `lead.score_band_changed` na lista de
-- reservados ao servidor, ao lado de `lead.date_field_due` e `lead.stage_stale`.
--
-- ─── O que fica de fora, de propósito ───────────────────────────────────────
--
-- O filtro da faixa de DESTINO no `trigger_config` (item 4 da #5354) e a nota
-- como condição das regras de automação ficam para depois: a nota como condição
-- que o PR #5410 leva vale para os fluxos de follow-up (#5355), não para as
-- regras de automação. Nada aqui promete esse filtro.
--
-- ─── A prova ────────────────────────────────────────────────────────────────
--
-- `tests/invariants/automation-send-whatsapp.test.ts`, caso 15, roda o caminho
-- inteiro: `recalculaScoreDoLead` grava a faixa nova, o `emit_event` carimba a
-- origem pelo par novo, `serviceForAutomation` resolve e a ação de WhatsApp
-- envia (sem migration/par ou voltando ao insert direto, o run termina
-- `failed`/`service_boundary_stale`).
-- `tests/invariants/gatilho-da-faixa-da-nota-alcanca-a-origem.test.ts` mede o
-- par, o carimbo gravado, a resolução e a reserva ao servidor.
-- ============================================================================

create or replace function public.fn_service_event_contact(p_org uuid,p_event_type text,p_entity_kind text,p_entity_id uuid)
returns table(contact_id uuid,suportado boolean) language plpgsql stable security definer set search_path=public as $$
begin
 if p_event_type in ('lead.created','lead.stage_changed','lead.tag_added','lead.date_field_due','lead.stage_stale','lead.score_band_changed') and p_entity_kind='crm_lead' then
   return query select (select l.contact_id from public.crm_leads l where l.organization_id=p_org and l.id=p_entity_id),true;
 elsif p_event_type in ('lead.won','lead.lost') and p_entity_kind in ('crm_lead','lead') then
   return query select (select l.contact_id from public.crm_leads l where l.organization_id=p_org and l.id=p_entity_id),true;
 elsif p_event_type in ('contact.tag_added','contact.birthday','contact.phone_added','satisfaction.rated') and p_entity_kind='contact' then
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
  if auth.uid() is not null and p_event_type in (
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
