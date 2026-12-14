-- manifest: **A mensagem cujo turno foi cancelado por "Assumir" é respondida quando a conversa volta ao automático (#6249).** `fn_interromper_turnos_ao_assumir` passa a gravar `conversations.metadata.inbound_pendente_na_pausa` quando cancela um `inbound_turn` que ainda estava `pending`, no formato que `marcarPendenciaNaPausa` já usa (#5593). A retomada ao devolver lê o marcador como sempre leu: nada muda com a opção `resume_on_handback` desligada, que é o padrão. Não marca quando houve passagem depois da última mensagem do cliente, nem quando quem transfere é o próprio turno. Mesma assinatura, mesmo gatilho e mesmos grants; nenhum dado é reescrito. Baseline INSTALL/UPDATE idempotente.
-- 9720 — o turno cancelado na fila ao assumir deixa pendência (#6249).
--
-- O cancelamento da 0594/9103 continua igual: o turno fica `failed` e não volta. O
-- turno que já estava `running` também continua sem marcador: ele pode ter respondido
-- em parte, e o que fazer com ele é decisão à parte.

create or replace function public.fn_interromper_turnos_ao_assumir()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_ultima timestamptz;
begin
  -- Distribuir ao responsável não é assumir; handoff é decisão do próprio turno.
  if new.reason not in ('claim', 'transfer') or new.to_user_id is null then return new; end if;
  -- O fato de atribuição deve corresponder ao dono real, na MESMA organização.
  if not exists (select 1 from public.conversations c
    where c.organization_id = new.organization_id and c.id = new.conversation_id
      and c.assigned_to_user_id = new.to_user_id) then return new; end if;
  -- O turno que PEDIU esta atribuição não perde o próprio comando (#3926): é o
  -- único poupado — os OUTROS turnos da conversa continuam revogados, e uma
  -- atribuição feita por pessoa (source_job_id nulo) revoga todos, como antes.
  insert into public.event_log (organization_id, event_type, entity_kind, entity_id, payload, status)
    select new.organization_id, 'conversation.autonomous_turn_revoked', 'job', j.id,
      jsonb_build_object('conversation_id', new.conversation_id, 'assignment_event_id', new.id), 'done'
    from public.job_queue j
    where j.organization_id = new.organization_id and j.kind = 'followup_turn' and j.status = 'running'
      and j.payload->'service_boundary'->>'conversation_id' = new.conversation_id::text
      and j.payload->'service_boundary'->>'organization_id' = new.organization_id::text
      and j.id is distinct from new.source_job_id
      and j.contact_id = (select c.contact_id from public.conversations c
        where c.organization_id = new.organization_id and c.id = new.conversation_id);
  -- #6249: o turno que ainda esperava na fila morre sem responder. Deixa na conversa
  -- o MESMO marcador do turno pulado pela pausa (`marcarPendenciaNaPausa`,
  -- lib/escalacao/pendencia-na-pausa.ts), e a devolução ao automático o responde.
  -- Tem de vir ANTES do update abaixo, que tira os turnos de `pending`.
  --
  -- `clock_timestamp()`, e não `now()`: o marcador só vale se for posterior à última
  -- mensagem, e a desta transação pode ter entrado depois de ela começar.
  select max(m.created_at) into v_ultima from public.messages m
   where m.organization_id = new.organization_id and m.conversation_id = new.conversation_id
     and m.direction = 'inbound' and m.type <> 'reaction';
  update public.conversations c
     set metadata = coalesce(c.metadata, '{}'::jsonb) || jsonb_build_object(
           'inbound_pendente_na_pausa', jsonb_build_object(
             'inbound_message_id', p.payload->>'inbound_message_id',
             'crm_event_id', p.payload->>'crm_event_id',
             'at', clock_timestamp()))
    from (select j.payload
            from public.job_queue j
            -- A conversa no join deixa o Postgres usar o índice de `messages`; sem ela, o
            -- cast em `m.id` varria a tabela inteira dentro da transação de quem assume.
            join public.messages m on m.organization_id = j.organization_id
             and m.conversation_id = new.conversation_id
             and m.id::text = j.payload->>'inbound_message_id'
           where j.organization_id = new.organization_id
             and j.payload->'service_boundary'->>'conversation_id' = new.conversation_id::text
             and j.payload->'service_boundary'->>'organization_id' = new.organization_id::text
             and j.id is distinct from new.source_job_id
             -- O mesmo recorte do cancelamento abaixo: só marca o que vai cancelar.
             and j.contact_id = (select c2.contact_id from public.conversations c2
                                  where c2.organization_id = new.organization_id and c2.id = new.conversation_id)
             and j.kind = 'inbound_turn' and j.status = 'pending'
           -- Mais de um na fila: o da mensagem mais nova, que é a que a retomada confere.
           order by m.created_at desc limit 1) p
   where c.organization_id = new.organization_id and c.id = new.conversation_id
     -- A mensagem que CAUSOU a passagem não é pendência: marcada, a IA passaria a
     -- conversa de novo logo depois da devolução. Na dúvida, nada é marcado, que é o
     -- comportamento de antes desta migration. Dois sinais:
     --  · houve passagem depois da última mensagem do cliente, venha ela do turno, do
     --    sentimento, da ferramenta do MCP ou de automação;
     --  · quem transfere é um turno (`source_job_id`, `crm_assign_conversation`), e a
     --    linha da passagem ainda nem existe neste instante.
     and new.source_job_id is null
     and not exists (select 1 from public.passagens_de_atendimento pa
                      where pa.organization_id = new.organization_id
                        and pa.conversation_id = new.conversation_id and pa.criado_em >= v_ultima);
  update public.job_queue j
     set status = 'failed', locked_by = null, locked_at = null,
         last_error = 'conversation_command_taken'
   where j.organization_id = new.organization_id
     and j.payload->'service_boundary'->>'conversation_id' = new.conversation_id::text
     and j.payload->'service_boundary'->>'organization_id' = new.organization_id::text
     and j.id is distinct from new.source_job_id
     and j.contact_id = (select c.contact_id from public.conversations c
       where c.organization_id = new.organization_id and c.id = new.conversation_id)
     and j.kind in ('inbound_turn', 'case_reply_turn')
     and j.status in ('pending', 'running');
  return new;
end;
$$;
revoke execute on function public.fn_interromper_turnos_ao_assumir() from public, anon, authenticated, service_role;
