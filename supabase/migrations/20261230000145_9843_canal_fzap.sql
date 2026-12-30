-- manifest: canal FZAP — colunas fzap_instance_id, fzap_token_encrypted, fzap_base_url e fzap_webhook_id em channel_sessions; provider 'fzap' nos CHECKs de channel_sessions e webhook_events_log; ramo fzap em channel_sessions_provider_ref_check exigindo token cifrado e base URL; índice único parcial por (organization_id, fzap_instance_id) ativo; trigger de ligação ao provedor passa a proteger as colunas FZAP de escrita por authenticated/anon; grant select das colunas não secretas para authenticated.
--
-- 9843 · Canal FZAP. Provider de WhatsApp por QR/Whatsmeow operado por API nativa.
-- A credencial da instância (token) e o segredo do webhook são cifrados;
-- `fzap_instance_id` pode ser nulo no modo manual quando a instância não informa id,
-- e por isso o ramo do CHECK não o exige. A URL base é exigida em todo modo porque
-- sem ela não há como falar com a instância. `conversations.channel` não muda:
-- FZAP transporta WhatsApp, e a conversa continua 'whatsapp'.
--
-- Alargamento puro dos CHECKs: nenhuma linha existente é violada. O índice único
-- parcial só considera linhas ativas `provider = 'fzap'` com `fzap_instance_id`
-- não nulo; não há dado antigo a deduplicar.

alter table public.channel_sessions
  add column if not exists fzap_instance_id text,
  add column if not exists fzap_token_encrypted bytea,
  add column if not exists fzap_base_url text,
  add column if not exists fzap_webhook_id text;

comment on column public.channel_sessions.fzap_instance_id is
  'Id da instância no FZAP (data.id de POST /admin/users). Nulo no modo manual quando a instância não informa id.';
comment on column public.channel_sessions.fzap_token_encrypted is
  'Token da instância FZAP cifrado. Segredo do servidor; authenticated/anon não lê nem escreve.';
comment on column public.channel_sessions.fzap_base_url is
  'Base URL do FZAP resolvida na conexão (env gerenciado ou informada no modo manual), sem barra final.';
comment on column public.channel_sessions.fzap_webhook_id is
  'Id do webhook criado por nós no FZAP (data.id de POST /webhook). Usado para atualizar/remover somente o nosso webhook.';

-- REGRA PARA QUEM VEM DEPOIS (baseline, bloco $sem_endereco_nem_segredo$):
-- coluna nova em channel_sessions leva, na mesma migration e no mesmo bloco do
-- baseline, `grant select (<coluna>) on public.channel_sessions to authenticated`.
-- Só as colunas não secretas: `fzap_token_encrypted` fica SEM o grant (segredo
-- termina em `_encrypted`); `webhook_path_token`/segredos seguem como estavam.
grant select (fzap_instance_id, fzap_base_url, fzap_webhook_id)
  on public.channel_sessions to authenticated;

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
    check (provider in ('waha', 'meta_cloud', 'zernio', 'zernio_social', 'wacalls', 'datafy', 'telegram', 'twilio', 'webchat', 'fzap'));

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
    (provider = 'webchat' and webchat_public_key is not null) or
    (provider = 'fzap' and fzap_token_encrypted is not null and fzap_base_url is not null)
  );

alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;

alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'telegram', 'twilio',
    'stripe', 'asaas', 'efi', 'loja_integrada', 'yampi', 'fzap'
  ));

create unique index if not exists channel_sessions_fzap_instance_id_ativo_unique
  on public.channel_sessions (organization_id, fzap_instance_id)
  where provider = 'fzap' and archived_at is null and fzap_instance_id is not null;

comment on index public.channel_sessions_fzap_instance_id_ativo_unique is
  'O mesmo fzap_instance_id ativo não pode aparecer duas vezes na mesma organização (canal FZAP).';

create or replace function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.zernio_credencial_da_instalacao then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.zernio_credencial_da_instalacao
       or new.zernio_account_id is not null
       or new.zernio_profile_id is not null
       or new.zernio_webhook_id is not null
       or new.meta_token_encrypted is not null
       or new.meta_phone_number_id is not null
       or new.meta_waba_id is not null
       or new.meta_connection_origin is not null
       or new.fzap_instance_id is not null
       or new.fzap_token_encrypted is not null
       or new.fzap_base_url is not null
       or new.fzap_webhook_id is not null then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.zernio_credencial_da_instalacao, new.zernio_account_id, new.zernio_profile_id, new.zernio_webhook_id)
       is distinct from
     (old.zernio_credencial_da_instalacao, old.zernio_account_id, old.zernio_profile_id, old.zernio_webhook_id)
     or (new.meta_token_encrypted, new.meta_phone_number_id, new.meta_waba_id, new.meta_connection_origin)
       is distinct from
     (old.meta_token_encrypted, old.meta_phone_number_id, old.meta_waba_id, old.meta_connection_origin)
     or (new.fzap_instance_id, new.fzap_token_encrypted, new.fzap_base_url, new.fzap_webhook_id)
       is distinct from
     (old.fzap_instance_id, old.fzap_token_encrypted, old.fzap_base_url, old.fzap_webhook_id)
     or (old.zernio_credencial_da_instalacao and
         (new.archived_at, new.provider, new.organization_id, new.phone_number)
           is distinct from
         (old.archived_at, old.provider, old.organization_id, old.phone_number)) then
    raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
  end if;
  return new;
end;
$fn$;

revoke execute on function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor() from public, anon, authenticated;

notify pgrst, 'reload schema';
