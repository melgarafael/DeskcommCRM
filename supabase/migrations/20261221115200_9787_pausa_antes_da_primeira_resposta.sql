-- manifest: **Opção POR CONEXÃO para a IA não pausar antes da primeira resposta do contato (prospecção externa, #6779).** Cria `fn_definir_pausa_antes_da_primeira_resposta(p_org uuid, p_canal uuid, p_ligado boolean)`, no molde da 0545: grava só a chave `nao_pausar_antes_da_primeira_resposta` em `channel_sessions.metadata` com `jsonb_set(..., create_missing=true)`, preservando `disabled`, `ai_gate` e as demais chaves; `where archived_at is null`, devolve linhas afetadas. Sem backfill (ausente = desligada, o padrão). Revoga EXECUTE de public, anon e authenticated; grant só a service_role. Idempotente; apêndice igual no `baseline.sql`.

-- A OPÇÃO É DA CONEXÃO, NÃO DA ORGANIZAÇÃO (#6779).
--
-- A opção análoga que já existia (`organizations.settings.prospeccao.nao_pausar_antes_da_primeira_resposta`,
-- #5179) exige que a conversa tenha nascido de campanha de prospecção do CRM
-- (`metadata.prospecting_campaign_id`) e por isso não alcança a prospecção
-- externa feita no Instagram/WhatsApp pelo Zernio. Aqui não há campanha do CRM:
-- a intenção é declarada na CONEXÃO (`channel_sessions.metadata`) e vale só
-- enquanto o contato ainda não respondeu (`conversations.last_inbound_at` nulo).
--
-- A chave nasce ausente e ausência é DESLIGADA (o comportamento de hoje: a
-- resposta manual pausa a IA por `manual_reply_silence_minutes`). Só o booleano
-- `true` liga (`lib/channels/pausa-antes-da-primeira-resposta.ts`).
--
-- Escrita atômica pelo mesmo motivo da 0545: uma leitura-modificação-escrita no
-- app perderia corrida contra o toggle de `disabled` (ou contra o acesso da IA)
-- e apagaria a chave da outra gravação.

create or replace function public.fn_definir_pausa_antes_da_primeira_resposta(
  p_org uuid,
  p_canal uuid,
  p_ligado boolean
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_linhas integer;
begin
  if p_ligado is null then
    raise exception 'estado da opção inválido' using errcode = '22023';
  end if;

  update public.channel_sessions
     set metadata = jsonb_set(
       coalesce(metadata, '{}'::jsonb),
       '{nao_pausar_antes_da_primeira_resposta}',
       to_jsonb(p_ligado),
       true
     )
   where organization_id = p_org
     and id = p_canal
     and archived_at is null;

  get diagnostics v_linhas = row_count;
  return v_linhas;
end;
$$;

revoke execute on function public.fn_definir_pausa_antes_da_primeira_resposta(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_definir_pausa_antes_da_primeira_resposta(uuid, uuid, boolean)
  to service_role;

notify pgrst, 'reload schema';
