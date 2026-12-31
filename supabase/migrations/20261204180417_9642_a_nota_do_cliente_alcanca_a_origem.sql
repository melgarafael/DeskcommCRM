-- manifest: **A nota do cliente alcança a origem do atendimento: o par `(satisfaction.rated, contact)` entra na tabela de pares `(tipo, entidade) → contato`.** O gatilho "quando o cliente responder a nota de 1 a 5" emite `satisfaction.rated` com a entidade **contato**, pelo servidor e sem `service_origin` — origem é campo do servidor. O par `(satisfaction.rated, contact)` não estava na tabela que as duas pontas leem (`fn_service_event_contact`): sem ele o `emit_event` não carimba a origem e `fn_service_event_origin` recusa com `service_event_origin_unsupported` (`PT409`), então uma regra "nota recebida → enviar WhatsApp" termina em `service_boundary_stale`. Esta migration mapeia o par para o próprio contato, na mesma forma dos tipos `contact.*`. Nenhum par existente muda e o `else` segue devolvendo `suportado=false`. Corpo derivado da última definição da função; assinatura, nomes de parâmetro, `returns table`, `stable`, `security definer`, `search_path` e grants INALTERADOS. Sem tabela, coluna nem dado novo. Idempotente (`create or replace`); espelho idêntico no apêndice do `supabase/baseline.sql`, antes da cascata da 9243 e da VARREDURA anon; `MANIFEST.md` é histórico e não recebe linha.
--
-- 9642 — a nota do cliente alcança a origem do atendimento.
--
-- ─── O defeito ─────────────────────────────────────────────────────────────
--
-- `satisfaction.rated` é emitido pelo servidor com `entity_kind='contact'` e
-- `entity_id` = o contato que deu a nota. `emit_event` grava o `entity_kind`
-- como recebido e, para carimbar `service_origin` (`kind='command'`), consulta
-- `fn_service_event_contact`; `fn_service_event_origin` resolve pela mesma
-- tabela. Com o par fora dela, as duas pontas caem no `else`
-- (`suportado=false`): o evento nasce sem origem, `fn_service_event_origin`
-- levanta `PT409` e a ação de mensagem da regra termina em
-- `service_boundary_stale`.
--
-- ─── A mudança ─────────────────────────────────────────────────────────────
--
-- `'satisfaction.rated'` entra na lista do ramo que já resolve
-- `entity_kind='contact'`. Não há ramo novo: a entidade é a mesma e a consulta
-- (com o filtro `organization_id=p_org`) seria byte a byte a mesma. O par com
-- outra entidade (`crm_lead`, por exemplo) e qualquer tipo não mapeado seguem
-- no `else`, que continua sendo a recusa declarada.
--
-- ─── Reaplicação ───────────────────────────────────────────────────────────
--
-- `create or replace function` de assinatura inalterada: rodar duas vezes não
-- erra e o corpo final é o mesmo. `revoke`/`grant` repetidos, como as vizinhas
-- (0670, 9206, 9470).

create or replace function public.fn_service_event_contact(p_org uuid,p_event_type text,p_entity_kind text,p_entity_id uuid)
returns table(contact_id uuid,suportado boolean) language plpgsql stable security definer set search_path=public as $$
begin
 if p_event_type in ('lead.created','lead.stage_changed','lead.tag_added','lead.date_field_due','lead.stage_stale') and p_entity_kind='crm_lead' then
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
