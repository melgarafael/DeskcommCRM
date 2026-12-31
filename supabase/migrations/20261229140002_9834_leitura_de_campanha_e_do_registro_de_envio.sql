-- manifest: **Destinatário de campanha é lido de `manager` para cima, e o registro de envio segue quem atende.** `campaign_recipients` ganha policy restritiva de leitura e `grant select` só das colunas que as telas pedem; `before_send_traces` segue a visibilidade das conversas do contato. Escrita e `service_role` inalterados. Gate: `tests/invariants/leitura-de-campanha-e-registro-de-envio.test.ts`.
--
-- As telas de campanha pedem `manager`; a leitura pela sessão pede o mesmo, ou quem administra a
-- plataforma. Lista FECHADA de colunas: coluna nova que uma tela leia pela sessão precisa de
-- `grant select (<coluna>)`. O papel é conferido por organização, não por linha.
do $destinatarios$
begin
  revoke all on table public.campaign_recipients from public, anon, authenticated;
  grant select (id, organization_id, campaign_id, contact_id, conversation_id, status, eligibility_status,
    exclusion_reason, last_error_code, last_error_detail, sent_at, delivered_at, read_at, replied_at,
    opted_out_at, created_at, channel_session_id) on public.campaign_recipients to authenticated;
  grant all on table public.campaign_recipients to service_role;
  drop policy if exists papel_da_rota_select on public.campaign_recipients;
  create policy papel_da_rota_select on public.campaign_recipients
    as restrictive for select to authenticated
    using ((select public.fn_is_platform_admin())
      or organization_id in (select o from public.fn_user_org_ids() o where public.fn_role_at_least(o, 'manager')));
end
$destinatarios$;

-- O registro de envio de um contato é lido por quem o atende: quem lê a organização inteira ou
-- enxerga alguma conversa dele. Contato pessoal é só de quem o marcou. Restritiva: a policy de
-- organização continua valendo.
do $registro_de_envio$
begin
  drop policy if exists segue_o_atendimento_do_contato on public.before_send_traces;
  create policy segue_o_atendimento_do_contato on public.before_send_traces
    as restrictive for select to authenticated
    using (contact_id not in (select public.fn_contatos_pessoais_de_outras_pessoas()) and (
      organization_id in (select s.organization_id from public.fn_conversation_scope() s where s.org_wide_read)
      or exists (select 1 from public.conversations c
                  where c.contact_id = before_send_traces.contact_id
                    and c.organization_id = before_send_traces.organization_id)));
end
$registro_de_envio$;

notify pgrst, 'reload schema';
