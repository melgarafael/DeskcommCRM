-- manifest: a inscrição de follow-up que termina (concluída, cancelada ou morta) encerra na mesma transação o `followup_turn` dela que ainda estava `pending` na fila, e os que já tinham sobrado são encerrados (#7201).
--
-- 9821 — #7201. O motor e os cancelamentos só escreviam na inscrição. Com o canal fora do ar
-- o turno fica retido, sem hora para sair; a inscrição acabava, o turno continuava `pending` e,
-- na volta do canal, era liberado e falhava com `service_boundary_stale`, porque
-- `fn_appointment_enrollment_current` exige inscrição viva.
--
-- É gatilho, e não código em cada chamador, porque quem encerra inscrição são muitos: o motor,
-- a resposta do contato, o opt-out, a troca de etapa, a tela. O turno `running` não é tocado: ele
-- tem dono, e o handler confere a inscrição antes de enviar.
--
-- `fn_followup_generation_write` é o corpo da última definição (9693) com um bloco a mais.
-- Prova: tests/invariants/followup-envio-retido-7201.test.ts.

create or replace function public.fn_followup_generation_write()
returns trigger language plpgsql security definer set search_path=public as $$
begin
 -- #1862 — DELETE que chega em CASCATA não é escrita de follow-up. Este gatilho
 -- é BEFORE ROW: o DELETE vindo de `on delete cascade` roda sob o gatilho da
 -- chave estrangeira, com `pg_trigger_depth() > 1`. Passa QUALQUER cascata, não
 -- só a da ficha: apagar o contato, a inscrição (followup_enrollments), o fluxo
 -- (followup_flow_pointers) ou a organização leva junto os registros internos.
 -- O turno que sobra sem inscrição/evento falha fechado em
 -- fn_followup_job_current. A profundidade não distingue cascata de DELETE
 -- feito por outro gatilho: hoje nenhum gatilho apaga nestas duas tabelas, e
 -- quem criar um herda esta passagem. O DELETE DIRETO (profundidade 1, com
 -- `auth.uid()`) continua caindo na recusa abaixo — a 42501 não afrouxa.
 if tg_op='DELETE' and pg_trigger_depth()>1 then return old; end if;
 if tg_table_name='job_queue' then
  -- #6044: a fusão de fichas reponta o job para a ficha que fica. Passa SÓ essa troca: a ficha
  -- antiga já aponta para a nova (`is_merged_into` é gravado antes do repontamento) e nenhuma outra
  -- coluna muda. Vem antes da recusa por `auth.uid()` porque quem junta fichas é um usuário logado.
  if tg_op='UPDATE' and old.kind='followup_turn' and new.contact_id is distinct from old.contact_id
   and to_jsonb(new)-'contact_id'=to_jsonb(old)-'contact_id'
   and exists(select 1 from public.contacts c where c.organization_id=old.organization_id and c.id=old.contact_id and c.is_merged_into=new.contact_id)
  then return new; end if;
  -- #7201: a inscrição que acaba encerra o turno que ficou na fila (gatilho abaixo). Passa SÓ essa
  -- escrita: vem de outro gatilho, a inscrição já está encerrada e nada além do desfecho muda. Vem
  -- antes da recusa por `auth.uid()` porque quem cancela pela tela é um usuário logado.
  if tg_op='UPDATE' and pg_trigger_depth()>1 and old.kind='followup_turn' and old.status='pending'
   and new.status='failed' and new.last_error='inscricao_encerrada'
   and to_jsonb(new)-'status'-'last_error'=to_jsonb(old)-'status'-'last_error'
   and exists(select 1 from public.followup_enrollments e where e.organization_id=old.organization_id
    and e.id::text=old.payload->>'followup_enrollment_id' and e.status in ('completed','cancelled','dead'))
  then return new; end if;
  if auth.uid() is not null and ((tg_op<>'DELETE' and new.kind='followup_turn') or (tg_op<>'INSERT' and old.kind='followup_turn')) then
   raise exception 'followup_job_internal' using errcode='42501';
  end if;
  if tg_op='UPDATE' and old.kind='followup_turn' then
   if new.organization_id<>old.organization_id or new.contact_id is distinct from old.contact_id or new.kind<>old.kind
    or new.payload->'followup_enrollment_id' is distinct from old.payload->'followup_enrollment_id'
    or new.payload->'node_id' is distinct from old.payload->'node_id'
    or new.payload->'source_step_key' is distinct from old.payload->'source_step_key'
   then raise exception 'followup_job_origin_immutable' using errcode='42501'; end if;
  end if;
 elsif auth.uid() is not null and (
   (tg_op<>'DELETE' and (new.idempotency_key ~ ':[0-9]+$' or new.event_type='turn_discarded'))
   or (tg_op<>'INSERT' and (old.idempotency_key ~ ':[0-9]+$' or old.event_type='turn_discarded'))) then
  raise exception 'followup_step_internal' using errcode='42501';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end; $$;
revoke all on function public.fn_followup_generation_write() from public,anon,authenticated;

create or replace function public.fn_followup_encerra_turno_pendente()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.job_queue j set status='failed', last_error='inscricao_encerrada'
  where j.organization_id=new.organization_id and j.kind='followup_turn' and j.status='pending'
   and j.payload->>'followup_enrollment_id'=new.id::text;
 return null;
end; $$;
revoke all on function public.fn_followup_encerra_turno_pendente() from public,anon,authenticated;

drop trigger if exists trg_followup_encerra_turno_pendente on public.followup_enrollments;
create trigger trg_followup_encerra_turno_pendente after update of status on public.followup_enrollments
 for each row when (new.status in ('completed','cancelled','dead') and old.status is distinct from new.status)
 execute function public.fn_followup_encerra_turno_pendente();

-- Os que já sobraram: sem isto, cada um ainda seria liberado na volta do canal.
update public.job_queue j set status='failed', last_error='inscricao_encerrada'
  from public.followup_enrollments e
 where j.kind='followup_turn' and j.status='pending'
   and e.organization_id=j.organization_id and e.id::text=j.payload->>'followup_enrollment_id'
   and e.status in ('completed','cancelled','dead');
