-- manifest: fn_cobranca_suspender_se_devendo reconfere prazo_extra_ate sob o mesmo for update: a régua que decidiu suspender antes do "Dar prazo" não suspende depois dele.
--
-- 9686. O corpo é o da 0601 com uma mudança: além de `estado`, a função lê
-- `prazo_extra_ate` na linha travada e recusa (`motivo = 'prazo_extra'`) quando
-- o prazo dado pelo dono ainda não passou. Assinatura e grants não mudam.

-- ─── a suspensão da régua respeita o prazo gravado no meio ──────────────────
--
-- `aplicarRegua` (lib/cobranca/sincronizar.ts) decide sobre uma leitura da
-- assinatura e só depois chama esta função. A função já reconferia o estado
-- (um pagamento gravado no meio), mas não o prazo: se o dono deu prazo entre a
-- leitura e a chamada, a rota respondia 200 ("a régua não suspende antes dele"),
-- não reativava nada (a empresa ainda estava ativa) e a régua suspendia em
-- seguida. Suspensa e em atraso, a régua só manda lembrete: a empresa ficava
-- parada até pagar ou até o dono dar prazo de novo.
create or replace function public.fn_cobranca_suspender_se_devendo(p_org uuid, p_motivo text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_prazo timestamptz;
begin
  select a.prazo_extra_ate into v_prazo
    from public.cobranca_assinaturas a
   where a.organization_id = p_org and a.estado in ('em_atraso', 'cancelada')
   for update;
  if not found then
    return jsonb_build_object('changed', false, 'motivo', 'nao_deve');
  end if;
  if v_prazo is not null and v_prazo > now() then
    return jsonb_build_object('changed', false, 'motivo', 'prazo_extra');
  end if;
  return public.fn_suspender_organizacao(p_org, 'cobranca', p_motivo, null);
end;
$$;

revoke execute on function public.fn_cobranca_suspender_se_devendo(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_cobranca_suspender_se_devendo(uuid, text) to service_role;
