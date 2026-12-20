-- manifest: **A organização parada pelo `store/redact` da Nuvemshop volta a operar (doc 564).** Até o #6664, desinstalar o app da Nuvemshop deixava a organização `redacted`, sem botão para reativar. Esta migration devolve ao estado de antes (`active`, ou `suspended` se já estava suspensa) a organização cujo único pedido de LGPD de organização inteira foi o `store_redact`, com uma linha de auditoria por organização. Os contatos já anonimizados NÃO voltam. Organização com pedido de exclusão inteira (`redact` de escopo `tenant`) fica como está.
--
-- Quem é curada — as quatro condições, cada uma fecha um caminho:
--   1. `status = 'redacted'`.
--   2. Existe um `store_redact` de escopo `tenant` que o worker terminou
--      (`completed` ou `pending_review` com `completed_at`): até o 08abc2cda1 o
--      worker virava a organização mesmo com contato que falhou, e o pedido
--      ficava em revisão.
--   3. O `redacted_at` cai entre o `received_at` e o `completed_at` desse
--      pedido: foi aquele worker que gravou. Organização parada à mão DEPOIS
--      de o pedido terminar fica. A parada à mão ANTES de o aviso chegar NÃO
--      é distinguível: o worker antigo regravava `redacted_at` sem olhar o
--      status, a data cai na janela e a cura a reativa. É o risco residual
--      aceito (nenhum caminho do produto grava `redacted` à mão, e a cura não
--      devolve dado nenhum: os contatos seguem anonimizados).
--   4. Nenhum pedido de escopo `tenant` de outro tipo, em qualquer estado:
--      quem pediu a exclusão da organização inteira continua apagado.
--
-- Para onde volta: `suspended` quando `suspended_at` está gravado (o worker
-- trocava o status sem limpar a suspensão, e só `fn_reativar_organizacao` a
-- limpa), senão `active`. A que volta a operar passa pela mesma limpeza de
-- fila da reativação (`fn_org_parada_descarta_fila`): o trabalho que ficou
-- pendente durante a parada não dispara de uma vez.
--
-- Idempotente: a curada sai da condição 1, e a segunda passada não acha nada.
do $cura_9774$
declare
  v_org record;
  v_status text;
begin
  for v_org in
    select o.id, o.redacted_at, (o.suspended_at is not null) as estava_suspensa
      from public.organizations o
     where o.status = 'redacted'
       and exists (
         select 1 from public.lgpd_requests r
          where r.organization_id = o.id
            and r.request_type = 'store_redact'
            and r.scope = 'tenant'
            and r.status in ('completed', 'pending_review')
            and o.redacted_at between r.received_at and r.completed_at)
       and not exists (
         select 1 from public.lgpd_requests r
          where r.organization_id = o.id
            and r.scope = 'tenant'
            and r.request_type <> 'store_redact')
     for update of o
  loop
    v_status := case when v_org.estava_suspensa then 'suspended' else 'active' end;

    update public.organizations
       set status = v_status, redacted_at = null
     where id = v_org.id;

    if v_status = 'active' then
      perform public.fn_org_parada_descarta_fila(v_org.id);
    end if;

    insert into public.api_audit_log (organization_id, action, resource_type, resource_id, metadata, bypassed_rls)
    values (v_org.id, 'lgpd.store_redact_org_restored', 'organization', v_org.id,
            jsonb_build_object('migration', '9774', 'status_restaurado', v_status,
                               'redacted_at_anterior', v_org.redacted_at,
                               'contatos_restaurados', false),
            true);
  end loop;
end
$cura_9774$;
