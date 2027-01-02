-- manifest: O aviso de agendamento ao dono passa a sair pelo número que só manda modelo aprovado (oficial) fora das 24 h: config_aviso_de_agendamento.modelo_id (uma variável, como o 9094 do aviso de caso) + fn_definir_modelo_do_aviso_de_agendamento.
--
-- 9812 — O aviso de agendamento (0753: marcado, remarcado,
-- cancelado e o resumo das 7h) só mandava TEXTO LIVRE, e o motor condenava a
-- entrega com `canal_nao_aceita_aviso_livre` quando a conexão era um número
-- oficial. Numa empresa que só tem o número oficial ligado, o dono nunca era
-- avisado de que a IA remarcou uma reunião.
--
-- A solução é a MESMA do aviso de caso (9094): um modelo aprovado com UMA
-- variável no corpo, onde o aviso inteiro entra numa linha só
-- (`lib/escalacao/modelo-do-aviso.ts`, a regra única). Nada de transporte novo:
-- o envio já sabia mandar modelo (`TransporteDoAviso.envia` com `opcoes.modelo`).
--
-- Quando a configuração usa o número do aviso de caso e não escolheu modelo
-- próprio, vale o modelo do aviso de caso — é a mesma conexão e o mesmo número,
-- e quem já configurou um não precisa configurar dois. Essa queda é do MOTOR
-- (`carregaConfig`), não do banco: a coluna guarda só a escolha desta tela.
--
-- A escrita é por função PRÓPRIA, como a do lembrete (9326) e a do resumo
-- (9434): trocar a assinatura de `fn_definir_aviso_de_agendamento` derrubaria
-- a porta que todo clone já usa.

-- 1. A coluna. Nula = texto livre, ou o modelo do aviso de caso quando a
--    configuração usa aquele número.
alter table public.config_aviso_de_agendamento
  add column if not exists modelo_id uuid;

-- Auto-cura antes da FK: uma linha que aponte para modelo de outra organização
-- (só possível por escrita à mão) perde a escolha em vez de quebrar o update.
update public.config_aviso_de_agendamento c
   set modelo_id = null
 where c.modelo_id is not null
   and not exists (
         select 1 from public.meta_templates t
          where t.id = c.modelo_id
            and t.organization_id = c.organization_id);

-- A FK COMPOSTA da 9094: o modelo é DESTA organização, e apagar o modelo
-- devolve a escolha a nulo sem apagar a configuração.
do $$ begin
  alter table public.config_aviso_de_agendamento
    drop constraint if exists config_aviso_de_agendamento_modelo_org_fkey;
  alter table public.config_aviso_de_agendamento add constraint config_aviso_de_agendamento_modelo_org_fkey
    foreign key (organization_id, modelo_id)
    references public.meta_templates(organization_id, id)
    on delete set null (modelo_id) deferrable initially deferred;
end $$;

comment on column public.config_aviso_de_agendamento.modelo_id is
  'Modelo aprovado (meta_templates) que leva o aviso de agendamento e o resumo das 7h quando a conexão só manda modelo fora da janela de 24 h. Uma variável só, no corpo: o aviso entra nela numa linha só. Nulo = texto livre; com usa_numero_do_aviso_de_caso, nulo = o modelo do aviso de caso. Gravado por fn_definir_modelo_do_aviso_de_agendamento (admin). Migration 9812.';

-- 2. A porta de escrita. Mesmas guardas das irmãs: admin da organização,
--    escrita de suporte permitida e MFA provado na sessão. O modelo tem que
--    ser desta organização e da conexão que ENVIA (a própria ou a do aviso de
--    caso) — a mesma conferência da 9094.
create or replace function public.fn_definir_modelo_do_aviso_de_agendamento(
  p_org uuid,
  p_modelo uuid
) returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_antes uuid;
  v_usa boolean;
  v_channel uuid;
begin
  if auth.uid() is null or p_org is null
     or not public.fn_role_at_least(p_org, 'admin')
     or not public.fn_support_write_allowed(p_org) then
    raise exception 'aviso_de_agendamento_forbidden' using errcode = '42501';
  end if;
  if not public.fn_session_mfa_proven() then
    raise exception 'aviso_de_agendamento_mfa_required' using errcode = '42501';
  end if;

  select modelo_id, usa_numero_do_aviso_de_caso, channel_session_id
    into v_antes, v_usa, v_channel
    from public.config_aviso_de_agendamento
   where organization_id = p_org
   for update;
  if not found then
    raise exception 'aviso_de_agendamento_sem_config' using errcode = '22023';
  end if;

  if p_modelo is not null then
    if v_usa then
      select c.channel_session_id into v_channel
        from public.config_aviso_de_caso c
       where c.organization_id = p_org;
    end if;
    if v_channel is null or not exists (
         select 1 from public.meta_templates t
          where t.id = p_modelo
            and t.organization_id = p_org
            and (t.channel_session_id = v_channel
                 or (t.channel_session_id is null and exists (
                       select 1 from public.channel_sessions s
                        where s.organization_id = p_org
                          and s.id = v_channel
                          and s.provider = 'meta_cloud'
                          and s.meta_waba_id = t.waba_id)))) then
      raise exception 'aviso_de_agendamento_modelo_invalido' using errcode = '22023';
    end if;
  end if;

  update public.config_aviso_de_agendamento
     set modelo_id      = p_modelo,
         atualizado_por = auth.uid(),
         updated_at     = now()
   where organization_id = p_org;

  return v_antes;
end;
$$;
-- AS DUAS ORIGENS DE EXECUTE (item 9 da doutrina de migrations).
revoke all     on function public.fn_definir_modelo_do_aviso_de_agendamento(uuid,uuid) from public, anon;
grant  execute on function public.fn_definir_modelo_do_aviso_de_agendamento(uuid,uuid) to authenticated;

notify pgrst, 'reload schema';
