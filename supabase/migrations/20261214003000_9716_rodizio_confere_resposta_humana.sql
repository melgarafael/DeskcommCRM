-- manifest: **As duas devoluções passam a concordar sobre o que é uma resposta humana (#6123).** A devolução ao rodízio perguntava `sent_via in ('user','external_device')`; a devolução por prazo já usava a régua de `trg_mensagem_do_vendedor_e_atividade` (0686) mais o envio em nome de uma pessoa (9698). Com isso, reação de emoji (que sai com `sent_via = 'user'` e `type = 'reaction'`), aviso de sistema do aparelho (`type = 'system'` com `external_device`) e histórico importado DEPOIS da entrega (`metadata.historico_importado = 'true'`, cujo `created_at` é a hora da importação) seguravam a conversa com quem não respondeu; e o envio por token em nome de uma pessoa (`sent_via = 'system'` com `sent_on_behalf_of_user_id`) não contava, então a conversa saía de quem tinha respondido. `create or replace` de `fn_conversation_release_if_unanswered` com a MESMA assinatura de 4 argumentos (criar sobrecarga deixaria as duas versões vivas — o motivo que a 9692 registra), contando a régua inteira: `(sent_via in ('user','crm','external_device') or sent_on_behalf_of_user_id is not null)`, `type not in ('reaction','system')` e sem `historico_importado = 'true'`. A rota (`ultimaRespostaHumana`) recebe os mesmos filtros na mesma fatia. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9716 — a régua de "resposta humana" do rodízio é a MESMA da 9698.
--
-- Por que as duas camadas e não só a rota: a rota pula a conversa ANTES de
-- chegar ao banco, então é ela quem decide a maioria dos casos; mas entre a
-- varredura e o release a resposta pode entrar, e aí quem vê é este `exists`,
-- sob o lock da linha. Mexer só numa das duas deixa metade do defeito.
--
-- Por que `crm`: é o DEFAULT de `messages.sent_via` e a origem das linhas que o
-- próprio CRM grava em nome da equipe. A 0686 já a conta como fala humana; a
-- 9698 também. Sem ela aqui, as duas devoluções discordariam sobre a mesma
-- linha — que é exatamente o defeito desta issue.
--
-- `created_at` continua sendo o relógio, e é por isso que o acervo importado
-- precisa da exclusão explícita: a linha importada nasce com o `now()` do
-- insert, não com a data da conversa (essa vive em `sent_at`). Sem a marca,
-- importar o histórico depois da entrega segurava a conversa por semanas.
--
-- Devolve `true` quando soltou o dono e `false` quando a conversa mudou.

create or replace function public.fn_conversation_release_if_unanswered(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_entregue_em timestamptz
) returns boolean
language plpgsql
set search_path = public
as $$
begin
  -- A MESMA entrega: o dono lido e nenhuma atribuição depois dela (uma troca e a
  -- volta à mesma pessoa regravam `assigned_at`).
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and coalesce(assigned_at, '-infinity') <= p_entregue_em
   for no key update;
  if not found then
    return false;
  end if;

  -- A resposta é lida em `messages`, a mesma régua do cron: a linha nasce antes
  -- do envio ao provedor, e `last_outbound_at` só muda depois dele. "Humana" é
  -- a régua de `trg_mensagem_do_vendedor_e_atividade` (0686) mais o envio em nome
  -- de uma pessoa (9698): reação, aviso de sistema e histórico importado não são
  -- alguém respondendo ao cliente.
  if exists (
    select 1
      from public.messages
     where organization_id = p_organization_id
       and conversation_id = p_conversation_id
       and direction = 'outbound'
       and (sent_via in ('user', 'crm', 'external_device') or sent_on_behalf_of_user_id is not null)
       and type not in ('reaction', 'system')
       and coalesce(metadata ->> 'historico_importado', '') <> 'true'
       and created_at > p_entregue_em
  ) then
    return false;
  end if;

  return exists (
    select 1
      from public.fn_conversation_assign(
        p_organization_id, p_conversation_id, null, 'release', p_expected_assignee, true)
  );
end;
$$;

revoke execute on function public.fn_conversation_release_if_unanswered(uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.fn_conversation_release_if_unanswered(uuid, uuid, uuid, timestamptz)
  to service_role;

notify pgrst, 'reload schema';
