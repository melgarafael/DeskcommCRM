-- manifest: A opção crm.casos_tecnicos_para_equipe encaminha casos de resposta truncada para a fila humana e reserva o aviso técnico à administração.

alter table public.agent_inbox_items
  add column if not exists somente_admin boolean not null default false;

create or replace function public.fn_caso_de_falha_tecnica(p_source text, p_title text)
returns boolean
language sql immutable
set search_path = pg_catalog
as $$
  select coalesce(p_source = 'guardrail_autofallback' and p_title in (
    'Resposta do agente truncada — nenhuma mensagem saiu',
    'A correção automática da IA também falhou — nenhuma mensagem saiu'
  ), false)
$$;

create or replace function public.fn_publico_do_aviso_de_caso_tecnico()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE'
      and (new.organization_id, new.ref_kind, new.ref_id, new.somente_admin)
           is not distinct from (old.organization_id, old.ref_kind, old.ref_id, old.somente_admin) then
    return new;
  end if;

  new.somente_admin := new.ref_kind is not distinct from 'agent_case' and exists (
    select 1
    from public.agent_cases c
    join public.organizations o on o.id = c.organization_id
    where c.organization_id = new.organization_id and c.id = new.ref_id
      and o.settings #> '{crm,casos_tecnicos_para_equipe}' = 'true'::jsonb
      and public.fn_caso_de_falha_tecnica(c.source, c.title)
  );
  return new;
end;
$$;

drop trigger if exists trg_publico_do_aviso_de_caso_tecnico on public.agent_inbox_items;
create trigger trg_publico_do_aviso_de_caso_tecnico
  before insert or update of organization_id, ref_kind, ref_id, somente_admin on public.agent_inbox_items
  for each row execute function public.fn_publico_do_aviso_de_caso_tecnico();

drop policy if exists agent_inbox_tecnico_admin_only on public.agent_inbox_items;
create policy agent_inbox_tecnico_admin_only on public.agent_inbox_items
  as restrictive for all to authenticated
  using (
    not somente_admin or exists (
      select 1 from public.user_organizations u
      where u.organization_id = agent_inbox_items.organization_id and u.user_id = (select auth.uid())
        and u.role = 'admin' and u.accepted_at is not null and u.revoked_at is null
    )
  )
  with check (
    not somente_admin or exists (
      select 1 from public.user_organizations u
      where u.organization_id = agent_inbox_items.organization_id and u.user_id = (select auth.uid())
        and u.role = 'admin' and u.accepted_at is not null and u.revoked_at is null
    )
  );

create or replace function public.fn_caso_tecnico_encaminhar_para_equipe()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  alvo_contact uuid;
  observacao constant text := 'Atendimento encaminhado. Abra a conversa para conferir a última solicitação e continuar com o cliente.';
begin
  if new.status <> 'awaiting_human' or not public.fn_caso_de_falha_tecnica(new.source, new.title)
     or not exists (select 1 from public.organizations o where o.id = new.organization_id
       and o.settings #> '{crm,casos_tecnicos_para_equipe}' = 'true'::jsonb) then
    return null;
  end if;

  -- A fila humana reutiliza a pausa da automação e a passagem visíveis no Inbox.
  -- O vínculo com o atendimento é validado antes de mudar o estado.
  update public.conversations c
     set status = 'pending', assignee_kind = null, bot_silenced_until = 'infinity',
         last_handoff_at = now(), last_handoff_reason = 'revisao_tecnica_pendente_equipe',
         active_ai_agent_id = null, active_intent = null, active_agent_set_at = null,
         metadata = coalesce(c.metadata, '{}'::jsonb) - 'handoff_tecnico'
   where c.organization_id = new.organization_id and c.id = new.conversation_id
     and not c.is_group and c.assigned_to_user_id is null and c.assignee_kind is distinct from 'user'
     and c.status in ('open','ai_handling','pending')
     and c.service_revision::text = new.context_snapshot #>> '{service_boundary,service_revision}'
     and c.current_demanda_id::text is not distinct from new.context_snapshot #>> '{service_boundary,demanda_id}'
     and exists (select 1 from public.channel_sessions s
       where s.organization_id = c.organization_id and s.id = c.channel_session_id and s.archived_at is null)
     and not (c.status = 'pending' and c.bot_silenced_until is not distinct from 'infinity'::timestamptz)
  returning c.contact_id into alvo_contact;
  if not found then return null; end if;

  update public.contacts set force_human = true
    where organization_id = new.organization_id and id = alvo_contact and force_human is distinct from true;
  update public.cron_jobs set enabled = false, updated_at = now()
    where organization_id = new.organization_id and contact_id = alvo_contact and enabled;

  insert into public.passagens_de_atendimento (organization_id,contact_id,conversation_id,caso_id,motor,origem,motivo_codigo,title,body)
  values (new.organization_id,alvo_contact,new.conversation_id,new.id,'engine','runtime_nativo','verificacao_manual',
    'Atendimento precisa da recepção',observacao);

  update public.agent_inbox_items
     set severity = 'critical'
   where organization_id = new.organization_id and kind = 'handoff' and ref_kind = 'conversation'
     and ref_id = new.conversation_id and status = 'open';
  if not found then
    insert into public.agent_inbox_items (organization_id,kind,severity,title,body,ref_kind,ref_id)
    values (new.organization_id,'handoff','critical','Atendimento precisa da recepção',observacao,'conversation',new.conversation_id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_caso_tecnico_encaminhar_para_equipe on public.agent_cases;
create trigger trg_caso_tecnico_encaminhar_para_equipe
  after insert on public.agent_cases for each row
  execute function public.fn_caso_tecnico_encaminhar_para_equipe();

revoke execute on function public.fn_caso_de_falha_tecnica(text,text) from public, anon, authenticated;
revoke execute on function public.fn_publico_do_aviso_de_caso_tecnico() from public, anon, authenticated, service_role;
revoke execute on function public.fn_caso_tecnico_encaminhar_para_equipe() from public, anon, authenticated, service_role;
