-- manifest: **A devolução ao rodízio solta o dono só se ninguém respondeu.** O cron `rodizio-devolucao` lê a última resposta humana e, idas ao banco depois, solta o dono conferindo só quem ele é; a resposta que entrava nesse intervalo (pela tela, que grava a mensagem antes do envio ao provedor, ou pelo celular) não era vista, e a conversa saía de quem tinha acabado de responder. Uma troca de dono com volta à mesma pessoa no intervalo também passava. `fn_conversation_release_if_unanswered` trava a linha, confere o dono e que `assigned_at` não é posterior à entrega, reconfere em `messages` que não há saída humana depois da entrega e só então chama `fn_conversation_assign` (release) na MESMA transação. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9683 — a devolução ao rodízio reconfere a resposta humana sob o lock da linha.
--
-- Irmã de `fn_conversation_release_if_idle` (9472), com uma diferença deliberada:
-- a resposta é lida em `messages`, não em `conversations.last_outbound_at`. O envio
-- pela tela grava a mensagem ANTES de chamar o provedor e carimba a conversa só
-- DEPOIS dele (com o instante do começo da requisição); durante o envio a conversa
-- ainda parece sem resposta. `last_outbound_at` também mistura a IA com gente, e o
-- cron só conta gente (`sent_via` `user` ou `external_device`).
--
-- O corte é o instante da entrega (o último evento `routing`), o mesmo de
-- `houveRespostaHumanaDepoisDaEntrega`. `assigned_at` da entrega é gravado na mesma
-- transação do evento, então a entrega que vale passa no `<=`.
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
  -- do envio ao provedor, e `last_outbound_at` só muda depois dele.
  if exists (
    select 1
      from public.messages
     where organization_id = p_organization_id
       and conversation_id = p_conversation_id
       and direction = 'outbound'
       and sent_via in ('user', 'external_device')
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
