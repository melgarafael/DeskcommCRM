-- manifest: **A devolução por prazo reconfere o modo "IA com o dono" sob o lock.** A varredura de `handoff-devolucao` decide sobre a cópia lida no começo do lote, e ligar o modo só grava `metadata` e `bot_silenced_until` — nenhum dos três relógios que a 9698 conferia se move —, então a conversa saía do dono mesmo com o modo ligado (issue #6120). `fn_conversation_return_to_ai` reescrita com `create or replace`: a conferência dentro do `for no key update` passa a recusar a conversa COM dono e `metadata.ai_com_dono` booleano `true`, a mesma régua de `modoProtegeODono`; sem dono o modo é inerte e a conversa é devolvida como antes. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9715 — a devolução ao agente confere o "IA com o dono" de AGORA.
--
-- Por que aqui e não no app: `avaliarDevolucao` lê a página inteira antes de
-- devolver a primeira conversa, e `devolverAtendimentoAoAgente` relê a linha —
-- mas qualquer conferência fora da função deixa a janela entre a leitura e o
-- lock. Ligar o modo pela rota `conversations/[id]/ia-com-dono` grava só
-- `metadata` e `bot_silenced_until`; dono, status e os três relógios seguem
-- iguais, então nada barrava a devolução. A 9698 já confere tudo sob o lock; o
-- que faltava era esta chave.
--
-- A irmã do rodízio (9692) usa a mesma expressão, mas ali SEMPRE há dono. Aqui
-- `p_expected_assignee` pode ser nulo (passagem formal sem dono) e, sem dono, o
-- modo é inerte (`modoProtegeODono` em `lib/ai/elegibilidade/ia-com-dono.ts`):
-- a conversa segue a régua de sempre e pode voltar ao agente. Sem a saída pelo
-- nulo, uma chave `true` esquecida numa conversa sem dono a prenderia para
-- sempre fora da devolução.
--
-- Só o booleano `true` liga (`is distinct from 'true'::jsonb`), como no app:
-- `"true"`, `1` e `"sim"` são ausência.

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
  -- precondição), conversa não encerrada, nenhum sinal humano depois do corte
  -- e o modo "IA com o dono" ainda desligado.
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and assigned_to_user_id is not distinct from p_expected_assignee
     and status in ('open', 'pending', 'claimed', 'ai_handling')
     and coalesce(last_handoff_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(assigned_at, '-infinity') <= p_sem_sinal_humano_desde
     and coalesce(last_outbound_at, '-infinity') <= p_sem_sinal_humano_desde
     -- #6120: o modo ligado DEPOIS da varredura protege o dono do mesmo jeito.
     -- Sem dono ele é inerte — mesma régua de `modoProtegeODono`.
     and (assigned_to_user_id is null
          or (metadata -> 'ai_com_dono') is distinct from 'true'::jsonb)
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
