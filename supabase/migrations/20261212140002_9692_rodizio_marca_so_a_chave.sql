-- manifest: **A devolução ao rodízio grava só a marca dela, junto com a liberação.** O cron `rodizio-devolucao` marcava a conversa regravando `conversations.metadata` inteiro a partir da cópia lida no começo da varredura, e desfazia a marca do mesmo jeito. O que outro processo gravou na coluna depois daquela leitura era apagado, e o que a anonimização apagou voltava. `fn_conversation_return_to_routing` trava a linha, confere que o modo "IA com dono" não foi ligado, chama `fn_conversation_release_if_unanswered` (9683) e grava só a chave `devolucao_ao_rodizio`, tudo na MESMA transação: sem devolução não há marca, e não há marca a desfazer. Só `service_role`. Baseline INSTALL/UPDATE idempotente.
-- 9692 — a marca da devolução ao rodízio nasce na transação que solta o dono.
--
-- Por que um invólucro e não um parâmetro novo na 9683: outra lista de argumentos
-- criaria uma sobrecarga ao lado da função de 4 argumentos.
--
-- A marca chega pronta do app (`registrarDevolucaoAoRodizio`), que segue dono da
-- regra. Ela é calculada da cópia da varredura, e isso é seguro para ESTA chave:
-- só este cron a escreve, e só quando solta o dono. Se outra rodada tivesse
-- soltado antes, o dono ou `assigned_at` já não confeririam.
--
-- Devolve `true` quando soltou e marcou, e `false` quando a conversa mudou.

create or replace function public.fn_conversation_return_to_routing(
  p_organization_id uuid,
  p_conversation_id uuid,
  p_expected_assignee uuid,
  p_entregue_em timestamptz,
  p_marca jsonb
) returns boolean
language plpgsql
set search_path = public
as $$
begin
  -- "IA com dono" (`lib/ai/elegibilidade/ia-com-dono.ts`) protege o dono: só o
  -- booleano `true` liga. A varredura já conferiu; aqui vale o valor de AGORA.
  perform 1
    from public.conversations
   where id = p_conversation_id
     and organization_id = p_organization_id
     and (metadata -> 'ai_com_dono') is distinct from 'true'::jsonb
   for no key update;
  if not found then
    return false;
  end if;

  if not public.fn_conversation_release_if_unanswered(
    p_organization_id, p_conversation_id, p_expected_assignee, p_entregue_em) then
    return false;
  end if;

  -- Só a chave desta regra. As outras são de outros módulos.
  update public.conversations
     set metadata = case when jsonb_typeof(metadata) = 'object' then metadata else '{}'::jsonb end
                    || jsonb_build_object('devolucao_ao_rodizio', p_marca)
   where id = p_conversation_id
     and organization_id = p_organization_id;
  return true;
end;
$$;

revoke execute on function public.fn_conversation_return_to_routing(uuid, uuid, uuid, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.fn_conversation_return_to_routing(uuid, uuid, uuid, timestamptz, jsonb)
  to service_role;

notify pgrst, 'reload schema';
