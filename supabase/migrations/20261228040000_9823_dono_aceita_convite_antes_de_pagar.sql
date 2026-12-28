-- manifest: o dono convidado (`admin`) aceita o convite da empresa que nasceu suspensa à espera do primeiro pagamento, e a recusa por empresa suspensa ganha motivo próprio (#7208).
--
-- 9823 — #7208. Com plano de `trial_dias = 0` a empresa nasce suspensa por cobrança, e
-- `fn_accept_team_invite` só aceitava `status = 'active'`: o dono não entrava e ninguém chegava à
-- tela de pagamento. Papel que não é `admin`, suspensão administrativa e empresa que já pagou e
-- parou continuam recusados, agora com `organization_suspended`. O SQLSTATE segue 42501: quem lê só
-- o código continua recusando, e `lib/auth/aplicar-convite.ts` separa pela mensagem.
--
-- O corpo é o da 0237 com a checagem da empresa trocada e a do convite revogado antes dela. A
-- versão de 6 argumentos chama esta e não muda.
-- Prova: tests/invariants/organizacoes-criacao-e-convite.test.ts.

create or replace function public.fn_accept_team_invite(
  p_user uuid, p_org uuid, p_role text, p_invited_by uuid,
  p_issued_at timestamptz, p_invited_at timestamptz,
  p_interface_settings jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  m public.user_organizations%rowtype;
  v_status text;
  v_kind text;
begin
  if p_role not in ('viewer','agent','manager','admin') then
    raise exception 'invalid_role' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text || ':' || p_org::text, 0));
  select * into m from public.user_organizations
    where organization_id = p_org and user_id = p_user for update;
  -- Antes do estado da empresa: quem teve o acesso retirado lê "revogado", e não que ela está suspensa.
  if found and m.revoked_at is not null and (p_issued_at is null or p_issued_at <= m.revoked_at) then
    raise exception 'invite_revoked' using errcode = '42501';
  end if;

  select o.status, o.suspended_kind into v_status, v_kind
    from public.organizations o where o.id = p_org;
  if v_status = 'suspended' then
    -- #7208: a empresa de plano sem teste grátis nasce suspensa, e quem paga é o dono convidado.
    -- Par de `primeiroPagamentoPendente` (lib/cobranca/contratacao.ts). Tipo nulo vale como
    -- administrativa. A empresa continua suspensa: o aceite não libera o CRM.
    if p_role <> 'admin' or v_kind is distinct from 'cobranca' or not exists (
      select 1 from public.cobranca_assinaturas a
       where a.organization_id = p_org
         and a.pagamento_inicial_pendente
         and a.periodo_pago_desde is null
         and a.estado <> 'ativa'
    ) then
      raise exception 'organization_suspended' using errcode = '42501';
    end if;
  elsif v_status is distinct from 'active' then
    raise exception 'organization_unavailable' using errcode = '42501';
  end if;

  if m.id is not null and m.revoked_at is null and m.accepted_at is not null then
    return jsonb_build_object('id', m.id, 'changed', false);
  end if;
  if m.id is not null then
    update public.user_organizations set role = p_role, revoked_at = null, interface_settings = p_interface_settings,
      invited_by = coalesce(p_invited_by, invited_by), invited_at = p_invited_at,
      accepted_at = now(), updated_at = now()
      where organization_id = p_org and id = m.id returning * into m;
  else
    insert into public.user_organizations(organization_id, user_id, role, invited_by, invited_at, accepted_at, interface_settings)
      values (p_org, p_user, p_role, p_invited_by, p_invited_at, now(), p_interface_settings) returning * into m;
  end if;

  -- O DONO ASSUMIU. Só o vínculo MARCADO como provisório sai, e só ele.
  if p_role = 'admin' then
    delete from public.attendant_availability av
      where av.organization_id = p_org
        and av.user_id <> p_user
        and exists (select 1 from public.user_organizations uo
                     where uo.organization_id = p_org and uo.user_id = av.user_id
                       and uo.provisional_until_handover);

    delete from public.user_organizations uo
      where uo.organization_id = p_org
        and uo.provisional_until_handover
        and uo.user_id <> p_user;
  end if;

  return jsonb_build_object('id', m.id, 'changed', true);
end $$;

revoke all on function public.fn_accept_team_invite(uuid, uuid, text, uuid, timestamptz, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.fn_accept_team_invite(uuid, uuid, text, uuid, timestamptz, timestamptz, jsonb) to service_role;
