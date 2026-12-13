-- manifest: #5932 — o recibo da resposta aprovada funde, na MESMA transação, o callback mais recente do provedor (status/tempo/external_id), apaga a duplicata e mantém a fonte original
--
-- O callback `message.sent` da API chega como `sent_via='automation'` e pode
-- trazer depois `failed`/`delivered`/`read`. O recibo só apagava o eco
-- `external_device`; o chamador marcava o callback à mão ANTES da transação,
-- o que deixava três janelas: fonte errada em caso de falha, status novo
-- sobrescrito por um retrato velho e restauração fora da transação.
--
-- Esta versão faz tudo DENTRO da transação de `fn_reply_record_receipt`:
--  1. bloqueia a linha de callback mais recente (mesma org, conversa, sessão,
--     contato, direção e external_id), sem olhar corpo nem horário aproximado;
--  2. guarda status/ack/sent/delivered/read/error;
--  3. apaga as linhas de callback correspondentes (id <> a mensagem original);
--  4. grava no original o external_id e o estado mais recente, MANTENDO o
--     `sent_via` original (ai/user), e
--  5. atualiza o send_ledger para accepted (sent/delivered/read) ou failed.
-- Se qualquer passo falhar, a transação inteira volta: o callback continua
-- rastreável e nada é reportado como enviado.
create or replace function public.fn_reply_record_receipt(p_org uuid,p_job uuid,p_worker text,p_acquired_at timestamptz,p_message uuid,p_external text,p_echo_ids text[] default '{}')
returns jsonb language plpgsql security definer set search_path=public as $$
declare contact uuid;d public.ai_reply_drafts;m public.messages;cb public.messages;
begin
 select contact_id into contact from public.job_queue where organization_id=p_org and id=p_job;
 if contact is null then return null;end if;
 perform public.fn_service_lock(p_org,contact);
 perform 1 from public.contacts where organization_id=p_org and id=contact and not is_anonymized for share;
 if not found then return null;end if;
 select * into d from public.ai_reply_drafts where organization_id=p_org and send_job_id=p_job;
 if not found then return null;end if;
 perform 1 from public.conversations where organization_id=p_org and id=d.conversation_id and contact_id=contact for no key update;
 if not found then return null;end if;
 perform 1 from public.job_queue where organization_id=p_org and id=p_job for update;
 perform 1 from public.ai_reply_drafts where organization_id=p_org and id=d.id for update;
 if public.fn_reply_receipt_policy(p_org,p_job,p_worker,p_acquired_at)->>'current'<>'true' then return null;end if;
 select * into m from public.messages where organization_id=p_org and id=p_message and conversation_id=d.conversation_id and contact_id=d.contact_id and channel_session_id=d.channel_session_id and direction='outbound' and type='text' and body=d.approved_body and exists(select 1 from public.send_ledger l where l.organization_id=p_org and l.job_id=p_job and l.seq=1 and l.id::text=messages.metadata->>'idempotency_key') for update;
 if not found then return null;end if;

 -- A linha mais recente do MESMO envio. A chave é o external_id do provedor,
 -- restrita à organização/conversa/sessão/contato/direção; nunca o texto.
 select * into cb from public.messages
  where organization_id=p_org
    and conversation_id=d.conversation_id
    and channel_session_id=d.channel_session_id
    and contact_id=d.contact_id
    and direction='outbound'
    and sent_via in ('external_device','automation')
    and (external_id = any(p_echo_ids) or external_id = p_external)
    and id <> p_message
  order by updated_at desc, id desc
  limit 1
  for update;
 delete from public.messages
  where organization_id=p_org
    and conversation_id=d.conversation_id
    and channel_session_id=d.channel_session_id
    and contact_id=d.contact_id
    and direction='outbound'
    and sent_via in ('external_device','automation')
    and (external_id = any(p_echo_ids) or external_id = p_external)
    and id <> p_message;

 update public.messages set
   status=case when cb.id is null then 'sent' else cb.status end,
   external_id=p_external,
   ack=coalesce(cb.ack,0),
   sent_at=coalesce(cb.sent_at,m.sent_at),
   delivered_at=coalesce(cb.delivered_at,m.delivered_at),
   read_at=coalesce(cb.read_at,m.read_at),
   error_code=cb.error_code,
   error_message=cb.error_message,
   updated_at=now()
 where organization_id=p_org and id=p_message returning * into m;

 update public.send_ledger set
   status=case when m.status in ('sent','delivered','read') then 'accepted' else 'failed' end,
   crm_message_id=p_message,
   updated_at=now(),
   last_error=case when m.status='failed' then coalesce(m.error_code,'send_failed') else null end
 where organization_id=p_org and job_id=p_job and seq=1 and id::text=m.metadata->>'idempotency_key';

 update public.conversations set last_outbound_at=now(),last_message_at=now(),last_message_preview=left(d.approved_body,280),unread_count_for_assignee=0,awaiting_since=last_inbound_at where organization_id=p_org and id=d.conversation_id;
 update public.contacts set last_activity_at=now() where organization_id=p_org and id=contact;
 return to_jsonb(m);
end;$$;
revoke all on function public.fn_reply_record_receipt(uuid,uuid,text,timestamptz,uuid,text,text[]) from public,anon,authenticated;
grant execute on function public.fn_reply_record_receipt(uuid,uuid,text,timestamptz,uuid,text,text[]) to service_role;
