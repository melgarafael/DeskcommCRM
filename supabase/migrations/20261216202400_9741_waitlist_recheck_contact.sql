-- manifest: Recheck the waitlist contact after locking the entry so a concurrent merge cannot reserve a slot for the old contact (#6129).
-- Replaces the offer function from migration 9235. Keep record variables for installations without the optional module.

create or replace function public.fn_lista_de_espera_ofertar(
  p_org uuid, p_espera uuid, p_inicio timestamptz, p_fim timestamptz, p_fuso text,
  p_owner uuid, p_vaga_fim timestamptz, p_expira timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  w record;
  c record;
  t record;
  r jsonb;
  v_contato uuid;
  v_compromisso uuid;
  v_titulo text;
  v_nota text := 'Vaga segurada para a lista de espera. Confirme a resposta da pessoa, ou desmarque para chamar a próxima.';
begin
  select contact_id into v_contato from public.calendar_waitlist
   where organization_id = p_org and id = p_espera;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'inscricao_mudou');
  end if;

  -- Keep the booking writer's lock order: contact first, then calendar.
  perform public.fn_service_lock(p_org, v_contato);
  perform public.fn_calendar_service_lock(p_org);

  -- A merge can move the entry while we wait. The new contact is not locked.
  select contact_id, status, event_type_id, fora_da_fila_em into w from public.calendar_waitlist
   where organization_id = p_org and id = p_espera for update;
  if w.contact_id is distinct from v_contato
     or w.status is distinct from 'waiting' or w.fora_da_fila_em is not null then
    return jsonb_build_object('ok', false, 'motivo', 'inscricao_mudou');
  end if;

  select is_blocked, is_anonymized into c from public.contacts
   where organization_id = p_org and id = v_contato;
  if not found or c.is_blocked or c.is_anonymized then
    return jsonb_build_object('ok', false, 'motivo', 'contato_indisponivel');
  end if;

  select id, name, is_active, service_enabled, location_kind, location_details into t
    from public.calendar_event_types
   where organization_id = p_org and id = w.event_type_id;
  if not found or not t.is_active then
    return jsonb_build_object('ok', false, 'motivo', 'servico_indisponivel');
  end if;
  v_titulo := t.name || ' — encaixe da lista de espera';

  if t.service_enabled then
    begin
      r := public.fn_calendar_service_book(
        p_org,
        jsonb_build_object('type', 'api_token'),
        jsonb_build_object(
          'contact_id', v_contato, 'event_type_id', t.id, 'starts_at', p_inicio,
          'owner_user_id', p_owner, 'title', v_titulo, 'notes', v_nota,
          'operation_key', 'waitlist:' || gen_random_uuid()::text,
          'segurar_pendente', true
        )
      );
    exception when sqlstate 'PT409' then
      return jsonb_build_object('ok', false, 'motivo', 'servico_indisponivel');
    end;
    -- An existing booking for this slot is not a new offer.
    if coalesce((r->>'deduplicated')::boolean, false) then
      return jsonb_build_object('ok', false, 'motivo', 'inscricao_mudou');
    end if;
    v_compromisso := (r->>'id')::uuid;
  else
    if p_owner is null then
      return jsonb_build_object('ok', false, 'motivo', 'servico_indisponivel');
    end if;
    if exists (
      select 1 from public.calendar_appointments a
       where a.organization_id = p_org and a.owner_user_id = p_owner
         and a.status in ('pending', 'confirmed')
         and a.starts_at < p_fim and a.ends_at > p_inicio
    ) then
      return jsonb_build_object('ok', false, 'motivo', 'vaga_ja_ocupada');
    end if;
    begin
      insert into public.calendar_appointments (
        organization_id, event_type_id, title, starts_at, ends_at, time_zone, status,
        owner_user_id, contact_id, location_kind, location_details, notes,
        created_by_kind, source
      ) values (
        p_org, t.id, v_titulo, p_inicio, p_fim, p_fuso, 'pending',
        p_owner, v_contato, t.location_kind, t.location_details, v_nota,
        'system', 'mcp'
      ) returning id into v_compromisso;
    exception when unique_violation then
      return jsonb_build_object('ok', false, 'motivo', 'vaga_ja_ocupada');
    end;
  end if;

  update public.calendar_waitlist
     set status = 'offered', oferta_appointment_id = v_compromisso, oferta_expira_em = p_expira,
         oferta_vaga_fim = p_vaga_fim, ofertada_em = now(), updated_at = now()
   where organization_id = p_org and id = p_espera;

  return jsonb_build_object('ok', true, 'compromisso_id', v_compromisso);
end $f$;
revoke execute on function public.fn_lista_de_espera_ofertar(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.fn_lista_de_espera_ofertar(uuid, uuid, timestamptz, timestamptz, text, uuid, timestamptz, timestamptz)
  to service_role;
