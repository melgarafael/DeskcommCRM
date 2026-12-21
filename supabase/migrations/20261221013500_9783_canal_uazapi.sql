-- manifest: canal por QR em provedor hospedado (#4917, F1) — coluna uazapi_instance_id e vocabulário final de provider no banco
--
-- A instância e o proxy vivem FORA da VPS; no CRM a sessão só guarda o id da
-- instância. O token/servidor desta fatia ficam no ambiente da instalação; a F2
-- da issue os move para credencial cifrada por sessão/organização.
--
-- A conversa continua `channel = 'whatsapp'`: é o mesmo WhatsApp de aparelho
-- pareado, e a migração F4 reaproveita contato e conversa existentes.

alter table public.channel_sessions
  add column if not exists uazapi_instance_id text;

comment on column public.channel_sessions.uazapi_instance_id is
  'Identificador da instância no provedor hospedado de QR (#4917). Endereça a sessão; espelhado em lib/channels/session-ref.ts.';

-- Cada troca de restrição vai num bloco `do` só: o update.sh reaplica sem
-- ON_ERROR_STOP e em autocommit, e um drop solto seguido de um add que falha
-- deixaria a tabela sem a regra.
do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
  check (provider = any (array[
    'waha'::text,
    'meta_cloud'::text,
    'zernio'::text,
    'wacalls'::text,
    'zernio_social'::text,
    'datafy'::text,
    'telegram'::text,
    'twilio'::text,
    'webchat'::text,
    'uazapi'::text
  ]));
end
$x$;

do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'       and waha_session_name      is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id   is not null) or
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls'    and wacalls_session_id     is not null) or
    (provider = 'datafy'     and datafy_phone_number_id is not null) or
    (provider = 'telegram'   and telegram_bot_id        is not null) or
    (provider = 'twilio'     and twilio_phone_number_sid is not null) or
    (provider = 'webchat'    and webchat_public_key     is not null) or
    (provider = 'uazapi'     and uazapi_instance_id     is not null)
  );
end
$x$;

do $x$
begin
alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;

alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
    'twilio', 'stripe', 'asaas', 'efi', 'telegram', 'loja_integrada',
    -- A lista é a final da cadeia (9760) mais o valor deste canal: a 9760
    -- (Yampi, #5853) é posterior ao número antigo desta migration e reconstruiu
    -- o CHECK sem 'uazapi', então este arquivo foi renumerado para vir depois
    -- dela e repetir a lista inteira (monotonicidade da #159).
    'yampi', 'uazapi'
  ));
end
$x$;

comment on constraint channel_sessions_provider_check on public.channel_sessions is
  'Vocabulário final de providers de channel_sessions, incluindo uazapi (#4917).';

notify pgrst, 'reload schema';
