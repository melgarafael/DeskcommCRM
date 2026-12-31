-- manifest: canal de SMS (#4415) — fn_upsert_wa_conversation tira o canal da conexão (sms), colunas do número e da conta do fornecedor de SMS, provider 'twilio' nos CHECKs de channel_sessions e webhook_events_log, canal 'sms' em conversations, e um número de SMS = uma conexão ativa, e uma conexão de SMS ativa por organização
--
-- 9732 · Canal de SMS (issue #4415). Nasceu como 9364 no PR #4574; virou 9611 ao
-- juntar com a main de 01/12/2026, 9623 em 02/12, quando a 9611 da main (tag de
-- contato novo) entrou antes, 9634 em 03/12, porque a 9623 também estava em
-- dois PRs abertos, 9718 em 08/12: a 9664 da main reescreveu
-- `fn_upsert_wa_conversation` (leitura antes do INSERT) com 'whatsapp' fixo, e
-- roda depois de qualquer número menor; e 9732 em 16/12, acima do teto da main
-- (9731), na vez do PR na fila do banco. Esta migration precisa vir DEPOIS da 9664,
-- e o corpo abaixo é o da 9664 com o canal tirado da conexão.
--
-- ─── O que entra ────────────────────────────────────────────────────────────
-- Um provedor de canal de mensagem novo, ao lado de `waha`, `meta_cloud`,
-- `zernio` e `datafy`. O provider é o FORNECEDOR (`twilio`); a conversa que ele
-- abre é `channel = 'sms'`. Separar os dois deixa um segundo fornecedor de SMS
-- entrar depois como outra linha, sem renomear canal nenhum.
--
-- Colunas, nullable e vazias em toda instalação que não conecta SMS:
--   * `twilio_phone_number_sid` — id do NÚMERO no fornecedor (`PN…`). É o
--     sessionRef deste canal (lib/channels/session-ref.ts) e por ele a conexão
--     aponta o webhook de entrada do número.
--   * `twilio_account_sid` — id da CONTA (`AC…`). Não é segredo: vai na URL da
--     API e em todo webhook; serve para conferir que a entrada é desta conta.
-- A CHAVE da conta não ganha coluna própria: no fornecedor de SMS, quem assina
-- cada webhook é a própria chave da conta, então ela É o segredo do webhook da
-- conexão e mora na coluna comum `webhook_secret_encrypted` (cifrada como as
-- demais). Duas colunas com o mesmo segredo seriam duas fontes que podem
-- divergir numa troca de chave. O telefone (E.164) vai na coluna comum
-- `phone_number`, como nos outros canais por telefone.
--
-- ─── Por que recriar os CHECKs inteiros ─────────────────────────────────────
-- `channel_sessions_provider_check` é o vocabulário fechado; o
-- `channel_sessions_provider_ref_check` exige a coluna do provider da vez NOT
-- NULL. `webhook_events_log_provider_check` entra junto porque a rota genérica
-- de canal arquiva o corpo cru ANTES de conferir a assinatura, com o provider
-- da SESSÃO (`lib/channels/arquivo-de-webhook.ts`): sem `twilio` ali, o arquivo
-- recusaria a linha e a entrada do SMS ficaria sem o único registro do que o
-- fornecedor mandou. `conversations_channel_check` ganha `sms`.
--
-- As listas são as da main de 14/12/2026 (com o Telegram da 9342, o chat no site
-- da 9471, o TikTok e o Efi da 9418 e a Loja Integrada da 9714) mais o SMS: recriar o CHECK sem um valor que
-- já existe derrubaria o outro canal. Quem mexer nestas listas depois soma aqui E
-- no bloco único do baseline.
--
-- Alargamento puro nos quatro: um CHECK que aceita mais valores não é violado
-- por linha que já passava pelo antigo, então não há backfill antes.
--
-- ─── Índice único entre ativos ──────────────────────────────────────────────
-- Um número de SMS é UMA conexão ativa: duas conexões com o mesmo número
-- disputariam o webhook do número no fornecedor e misturariam as caixas de
-- entrada. Nenhuma linha tem a coluna preenchida antes desta migration, então
-- não há duplicata a corrigir antes do índice.

alter table public.channel_sessions
  add column if not exists twilio_phone_number_sid text,
  add column if not exists twilio_account_sid text;

comment on column public.channel_sessions.twilio_phone_number_sid is
  'Id do número de SMS no fornecedor (PN…). É o sessionRef deste canal. Espelhado em lib/channels/session-ref.ts.';
comment on column public.channel_sessions.twilio_account_sid is
  'Id da conta de SMS no fornecedor (AC…). Não é segredo; confere que o webhook é desta conta.';

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
    check (provider in ('waha', 'meta_cloud', 'zernio', 'zernio_social', 'wacalls', 'datafy', 'telegram', 'twilio', 'webchat'));

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha' and waha_session_name is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls' and wacalls_session_id is not null) or
    (provider = 'datafy' and datafy_phone_number_id is not null) or
    (provider = 'telegram' and telegram_bot_id is not null) or
    (provider = 'twilio' and twilio_phone_number_sid is not null) or
    (provider = 'webchat' and webchat_public_key is not null)
  );

alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;

alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'telegram', 'twilio',
    'stripe', 'asaas', 'efi', 'loja_integrada'
  ));

alter table public.conversations
  drop constraint if exists conversations_channel_check;

alter table public.conversations
  add constraint conversations_channel_check
    check (channel in ('whatsapp', 'instagram', 'facebook', 'telegram', 'sms', 'webchat', 'tiktok'));

create unique index if not exists channel_sessions_twilio_phone_number_sid_ativo_unique
  on public.channel_sessions (twilio_phone_number_sid)
  where archived_at is null and twilio_phone_number_sid is not null;

comment on index public.channel_sessions_twilio_phone_number_sid_ativo_unique is
  'Um número de SMS é UMA conexão ativa (#4415): duas disputariam o webhook do número e misturariam as caixas de entrada.';

-- Uma conexão de SMS ATIVA por organização, como o chat do site
-- (`channel_sessions_webchat_org_ativa_unique`). A rota e `acharSessaoDeSms`
-- tratam a conexão como única; sem o índice, dois POST simultâneos passam pela
-- leitura da rota e gravam duas linhas ativas, e a segunda fica órfã: fora de
-- Conexões, sem como desconectar e ainda recebendo pelo próprio token.
-- O canal é novo nesta migration, então não há linha antiga a deduplicar.
create unique index if not exists channel_sessions_twilio_org_ativa_unique
  on public.channel_sessions (organization_id)
  where provider = 'twilio' and archived_at is null;

comment on index public.channel_sessions_twilio_org_ativa_unique is
  'Uma conexão de SMS ativa por organização (#4415): a tela e a rota tratam a conexão como única.';

-- ─── O canal da conversa vem da conexão ─────────────────────────────────────
-- `fn_upsert_wa_conversation` é o ponto único de abertura de conversa 1:1 por
-- conexão, e gravava `channel = 'whatsapp'` fixo. Conversa de SMS aberta pelo
-- CRM (automação, lembrete, envio por telefone) nascia marcada WhatsApp. A
-- assinatura, o dono e os grants não mudam (`create or replace` os preserva).
create or replace function public.fn_upsert_wa_conversation(
  p_org uuid, p_contact uuid, p_session uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_canal text;
begin
  -- Leitura primeiro, e sem trava (migration 9664, #5219): a conversa do par
  -- já existe em quase toda mensagem, e reescrevê-la custava uma posição de
  -- fila por entrega sem gravar informação nenhuma.
  select id into v_id from public.conversations
   where organization_id = p_org and contact_id = p_contact
     and channel_session_id = p_session and is_group = false;
  if v_id is not null then return v_id; end if;

  -- O canal da conversa vem da CONEXÃO (#4415): numa conexão de SMS a conversa
  -- nasce 'sms', em qualquer caminho que a abra (SMS recebido, automação,
  -- lembrete da agenda, envio por telefone, campanha). Antes era 'whatsapp' fixo.
  -- Conexão de outra organização ou inexistente cai no padrão de sempre.
  select case when s.provider = 'twilio' then 'sms' else 'whatsapp' end
    into v_canal
    from public.channel_sessions s
   where s.id = p_session and s.organization_id = p_org;

  -- Corrida de criação: `do nothing` mantém o MESMO alvo de conflito do
  -- `on conflict` antigo (o unique parcial 1:1), e a releitura devolve a linha
  -- que a outra transação gravou. Não captura `unique_violation` alheia.
  insert into public.conversations (organization_id, contact_id, channel_session_id, channel, status, is_group, unread_count_for_assignee, metadata)
  values (p_org, p_contact, p_session, coalesce(v_canal, 'whatsapp'), 'open', false, 0, '{}'::jsonb)
  on conflict (organization_id, contact_id, channel_session_id) where is_group = false
  do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.conversations
     where organization_id = p_org and contact_id = p_contact
       and channel_session_id = p_session and is_group = false;
  end if;
  return v_id;
end; $$;

notify pgrst, 'reload schema';
