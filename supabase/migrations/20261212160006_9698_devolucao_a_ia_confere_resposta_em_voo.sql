-- manifest: **A devolução automática ao agente não passa por cima de quem está respondendo.** O envio pela tela grava a mensagem antes de chamar o provedor e só depois carimba `conversations.last_outbound_at`; o eco do celular faz o mesmo. Nesse intervalo o cron `handoff-devolucao` via a conversa como parada e a devolvia à IA, com ou sem dono. `fn_conversation_return_to_ai` trava a linha, confere dono, status e os três relógios, reconfere em `messages` que não há fala humana depois do corte e só então solta o dono (`fn_conversation_release_if_idle`, 9472) e devolve o comando, tudo na MESMA transação. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9698 — a devolução por prazo vencido é uma transação só, e enxerga a resposta em voo.
--
-- Por que não só um `exists` na 9472: ela só atende a conversa COM dono. A passagem
-- formal sem dono era devolvida por um UPDATE do app, que não tem como olhar
-- `messages`. E com dono a devolução eram duas escritas: uma resposta entre soltar o
-- dono e entregar à IA passava; recusar só a segunda deixaria a conversa sem ninguém.
--
-- A marca `ia_retomada` chega pronta do app (`marcaDeRetomada`), que segue dono da regra.
--
-- Devolve `true` quando devolveu e `false` quando a conversa mudou.

create or replace function public.fn_conversation_return_to_ai(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_sem_sinal_humano_desde timestamptz,
  p_retomada jsonb
) returns boolean
language plpgsql
set search_path = public
as $$
begin
  -- O que a varredura decidiu tem de valer AGORA: mesmo dono (nulo é uma
  -- precondição), conversa não encerrada e nenhum sinal humano depois do corte.
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and status in ('open', 'pending', 'claimed', 'ai_handling')
     and coalesce(last_handoff_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(assigned_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(last_outbound_at, '-infinity') <= p_sem_sinal_humano_desde
   for no key update;
  if not found then
    return false;
  end if;

  -- A resposta em voo: a linha em `messages` nasce antes do envio ao provedor, e
  -- o carimbo na conversa só vem depois dele. "Humana" é a régua de
  -- `trg_mensagem_do_vendedor_e_atividade`, mais o envio em nome de uma pessoa
  -- (que sai com `sent_via = 'system'`).
  if exists (
    select 1
      from public.messages
     where organization_id = p_organization_id
       and conversation_id = p_conversation_id
       and direction = 'outbound'
       and (sent_via in ('user', 'crm', 'external_device') or sent_on_behalf_of_user_id is not null)
       and type not in ('reaction', 'system')
       and coalesce(metadata ->> 'historico_importado', '') <> 'true'
       and created_at > p_sem_sinal_humano_desde
  ) then
    return false;
  end if;

  if p_expected_assignee is not null and not public.fn_conversation_release_if_idle(
    p_organization_id, p_conversation_id, p_expected_assignee, p_sem_sinal_humano_desde) then
    return false;
  end if;

  update public.conversations
     set assignee_kind = 'ai',
         status = 'ai_handling',
         status_changed_at = now(),
         bot_silenced_until = null,
         last_handoff_at = null,
         last_handoff_reason = null,
         -- Só a chave desta regra. As outras são de outros módulos.
         metadata = case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end
                    || jsonb_build_object('ia_retomada', p_retomada)
   where id = p_conversation_id
     and organization_id = p_organization_id;
  return true;
end;
$$;

revoke execute on function public.fn_conversation_return_to_ai(uuid, uuid, uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_conversation_return_to_ai(uuid, uuid, uuid, timestamptz, jsonb)
  to service_role;

notify pgrst, 'reload schema';
