-- manifest: Canal OLX (chat de vendedor, issue #2927; módulo opcional, doc 294): alarga os CHECKs de provider de `channel_sessions` e `webhook_events_log` e o de `conversations.channel` para o valor `olx`, acrescenta as colunas da sessão da conta de vendedor (`olx_seller_id`, `olx_token_encrypted`) e o índice único entre ativos — numa migration só, acima do teto da main.
--
-- 9776 · Canal OLX (issue #2927) — consolidação da 9422, 9531 e 9717.
--
-- ─── Por que uma migration só, acima do teto da main ────────────────────────
--
-- A manutenção do projeto (doc 294, comentário de 19/12 no PR #3257) decidiu
-- que as mudanças de banco deste canal entram uma por vez, na fila, com as
-- migrations consolidadas numa só e carimbo ACIMA do teto da main do dia.
-- Este arquivo faz exatamente isso: substitui a 9422 (vocabulário e colunas),
-- a 9531 (forward-fix de `channel_sessions`/`conversations` depois da 9471 e
-- da 9520) e a 9717 (forward-fix do log depois da 9714) — nenhuma das três
-- esteve na main, então nenhuma instalação as aplicou.
--
-- Ficar acima do teto é o que impede a classe de defeito que a 9717 tentou
-- remendar: a 9471 (webchat), a 9520 (tiktok), a 9714 (Loja Integrada), a 9732
-- (SMS), a 9760 (Yampi) e a 9769 (YouTube) reconstroem estes mesmos CHECKs com
-- a lista que a main enxergava, sem `olx`. Com a migration da OLX POR ÚLTIMO,
-- o estado final da cadeia volta a aceitar `olx` nos quatro CHECKs, igual ao
-- bloco único do `baseline`, sem precisar declarar remoção em lugar nenhum.
--
-- ─── Reconstrução dos CHECKs: a lista inteira ───────────────────────────────
--
-- `channel_sessions_provider_check` é o vocabulário fechado;
-- `channel_sessions_provider_ref_check` exige a coluna do provider da vez NOT
-- NULL. Recriar com drop+add (nunca `exception when duplicate_object`) é o que
-- a 0131 estabeleceu. As listas abaixo são as da main de 20/12/2026 — com
-- `telegram` (9342), `webchat` (9471), `tiktok` (9520), `efi` (9418),
-- `loja_integrada` (9714), `twilio`/`sms` (9732), `youtube` (9769) e `yampi`
-- (9760) — mais `olx`. Um CHECK que aceita mais valores não é violado por linha
-- que já passava pelo antigo, então não há backfill antes.
--
-- ─── Índice único entre ativos ──────────────────────────────────────────────
--
-- Mesmo desenho da 0165/0387: `olx_seller_id` é identificador do PROVIDER, e
-- duas organizações com o mesmo id fariam `maybeSingle()` devolver `PGRST116`.
-- A dedup com sufixo `-conflito-<id>` torna a primeira passada idempotente num
-- banco que já tenha linhas repetidas.

alter table public.channel_sessions
  add column if not exists olx_seller_id text,
  add column if not exists olx_token_encrypted bytea;

comment on column public.channel_sessions.olx_seller_id is
  'id da conta de vendedor da OLX (issue #2927). É o sessionRef deste canal: a OLX endereça por thread/conta, não por telefone. Espelhado em lib/channels/session-ref.ts.';
comment on column public.channel_sessions.olx_token_encrypted is
  'Token OAuth 2.0 da OLX (scope=chat), cifrado por fn_encrypt_oauth. Nunca volta à tela depois de gravado.';

do $migration_9776$
begin
  alter table public.channel_sessions
    drop constraint if exists channel_sessions_provider_check;
  alter table public.channel_sessions
    add constraint channel_sessions_provider_check
    check (provider = any (array['waha'::text, 'meta_cloud'::text, 'zernio'::text, 'wacalls'::text, 'zernio_social'::text, 'datafy'::text, 'telegram'::text, 'olx'::text, 'twilio'::text, 'webchat'::text]));
end
$migration_9776$;

do $migration_9776$
begin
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
      (provider = 'olx' and olx_seller_id is not null) or
      (provider = 'twilio' and twilio_phone_number_sid is not null) or
      (provider = 'webchat' and webchat_public_key is not null)
    );
end
$migration_9776$;

do $migration_9776$
begin
  alter table public.webhook_events_log
    drop constraint if exists webhook_events_log_provider_check;
  alter table public.webhook_events_log
    add constraint webhook_events_log_provider_check check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'telegram', 'twilio',
      'stripe', 'asaas', 'efi', 'loja_integrada', 'yampi', 'olx'
    ));
end
$migration_9776$;

with ativos as (
  select id,
         row_number() over (
           partition by olx_seller_id
           order by created_at desc nulls last, id desc
         ) as posicao
    from public.channel_sessions
   where archived_at is null
     and olx_seller_id is not null
)
update public.channel_sessions s
   set olx_seller_id = s.olx_seller_id || '-conflito-' || s.id::text
  from ativos a
 where a.id = s.id
   and a.posicao > 1;

create unique index if not exists channel_sessions_olx_seller_id_ativo_unique
  on public.channel_sessions (olx_seller_id)
  where archived_at is null and olx_seller_id is not null;

-- A conversa do chat da OLX nasce com o canal dela, e não como `whatsapp`.
-- Alargamento puro: nenhuma linha que já passava é violada.
do $migration_9776$
begin
  alter table public.conversations
    drop constraint if exists conversations_channel_check;
  alter table public.conversations
    add constraint conversations_channel_check
    check (channel in ('whatsapp', 'instagram', 'facebook', 'telegram', 'olx', 'sms', 'webchat', 'tiktok', 'youtube'));
end
$migration_9776$;

notify pgrst, 'reload schema';
