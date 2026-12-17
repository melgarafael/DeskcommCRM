-- manifest: juntar fichas volta a funcionar quando a absorvida já teve turno de follow-up: o gatilho de job_queue deixa passar só a troca de contato que a própria fusão faz (#6044); e fn_followup_apply_step relê o contato da inscrição antes de travar o job, para essa fusão não inverter a ordem de travas (#6025).
--
-- 9693 — #6044 e #6025, juntas porque a primeira abre o caminho da segunda.
--
-- `fn_mesclar_contatos` reponta toda FK para `contacts`, inclusive `job_queue.contact_id`.
-- `fn_followup_generation_write` recusava a troca em qualquer job `followup_turn`, até
-- terminado, e a fusão inteira caía com 42501. Mesma família da #1862 (exclusão, 0488).
-- Com a fusão liberada, um passo de follow-up que lê o contato no meio dela pega o mutex
-- da ficha absorvida, trava o job e só depois pede o da que fica.
--
-- Os corpos são os da última definição do baseline, cada um com um bloco a mais. Assinatura,
-- grants e retorno não mudam.
-- Prova: tests/invariants/fusao-de-ficha-com-followup.test.ts.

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

create or replace function public.fn_followup_apply_step(p_org uuid,p_id uuid,p_revision bigint,p_patch jsonb,p_event jsonb)
returns bigint language plpgsql security definer set search_path=public as $$
declare revision bigint; contact uuid;
begin
 if p_event ? 'job_id' then
  select contact_id into contact from public.followup_enrollments where organization_id=p_org and id=p_id;
  perform public.fn_service_lock(p_org,contact);
  -- #6025: o contato foi lido SEM trava. Se uma fusão commitou nesse meio, o mutex acima é o da
  -- ficha absorvida, e `fn_followup_patch`, lá embaixo, pediria o da ficha que fica já com o job
  -- travado: a ordem inversa, 40P01 com uma segunda fusão que absorva essa ficha. Recusa antes da linha.
  if (select e.contact_id from public.followup_enrollments e where e.organization_id=p_org and e.id=p_id) is distinct from contact then
   raise exception 'followup_job_stale' using errcode='PT409';
  end if;
  perform 1 from public.job_queue where id=(p_event->>'job_id')::uuid and organization_id=p_org for update;
  if not public.fn_followup_claim_current(p_org,(p_event->>'job_id')::uuid,p_event->'job_claim'->>'worker_id',(p_event->'job_claim'->>'acquired_at')::timestamptz)
   or not public.fn_followup_job_current(p_org,(p_event->>'job_id')::uuid,p_id,p_event->>'node_id') then
   raise exception 'followup_job_stale' using errcode='PT409';
  end if;
 end if;
 revision:=public.fn_followup_patch(p_org,p_id,p_revision,p_patch);
 insert into public.followup_enrollment_events(organization_id,enrollment_id,node_id,event_type,payload,idempotency_key)
  values(p_org,p_id,p_event->>'node_id',p_event->>'event_type',coalesce(p_event->'payload','{}'::jsonb),p_event->>'idempotency_key');
 return revision;
end; $$;
revoke all on function public.fn_followup_apply_step(uuid,uuid,bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.fn_followup_apply_step(uuid,uuid,bigint,jsonb,jsonb) to service_role;
