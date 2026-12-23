-- canal de e-mail — primeira fatia (issue #1121)
-- manifest: e-mail nasce como canal (provider email, channel_sessions.email_address, CHECKs e índice único)
--
-- O e-mail nasce como canal de atendimento pelo caminho de SAÍDA:
--
--   * provider `email` no seam (`lib/channels/adapters/email.ts`), na matriz de
--     capacidades (`lib/channels/capabilities.ts`) e no `ProviderDeMensagem`;
--   * a conversa que ele abre leva `conversations.channel = 'email'`;
--   * a caixa conectada da organização é `channel_sessions.email_address` — o
--     `From:`/`Reply-To:` do envio (conta Resend da organização, #3560) e o
--     `sessionRef` do provider, como o `telegram_bot_id` é o do bot.
--
-- O endereço do CONTATO é o e-mail normalizado (`contacts.email_normalized`, ou
-- `contacts.email` quando falta) — por isso `email` fica fora de
-- `PROVIDERS_DE_TELEFONE`, como Telegram e webchat.
--
-- O que NÃO entra nesta fatia: transporte de ENTRADA (webhook), tela de
-- conexão, contato unificado, rascunho do agente e Microsoft 365. A constraint
-- de `webhook_events_log` já aceita `email` para a fatia de entrada não precisar
-- de outra migration de vocabulário; `acceptsInboundWebhook` segue falso e a
-- rota genérica não aceita `email` enquanto esse caminho não existir.

alter table public.channel_sessions
  add column if not exists email_address text;

-- Cada troca de restrição vai num bloco `do` só: o update.sh reaplica sem
-- ON_ERROR_STOP e em autocommit, e um drop solto seguido de um add que falha
-- deixaria a tabela sem a regra.
do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
  -- 'email' (migration 9780, issue #1121) somado ao BLOCO ÚNICO, lá no alto do
  -- baseline. Canal novo edita esta lista, e não acrescenta um segundo bloco.
  check (provider = any (array['waha'::text, 'meta_cloud'::text, 'zernio'::text, 'wacalls'::text, 'zernio_social'::text, 'datafy'::text, 'telegram'::text, 'twilio'::text, 'webchat'::text, 'email'::text]));
end
$x$;

do $x$
begin
alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'       and waha_session_name    is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    -- 'zernio_social' (migration 0368) endereça pelo MESMO `zernio_account_id`:
    -- é o mesmo intermediário, com outra superfície de canal.
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls'    and wacalls_session_id    is not null) or
    (provider = 'datafy'     and datafy_phone_number_id is not null) or
    -- Bot do Telegram (migration 9342): endereça pelo id do robô.
    (provider = 'telegram'   and telegram_bot_id      is not null) or
    -- SMS (migration 9732): endereça pelo id do número no fornecedor.
    (provider = 'twilio'     and twilio_phone_number_sid is not null) or
    -- Chat no site (9471): endereça pela chave pública do widget.
    (provider = 'webchat'    and webchat_public_key   is not null) or
    -- E-mail (migration 9780, #1121): endereça pela caixa conectada. Sem o
    -- endereço, o envio não tem `From:` nem `Reply-To:` e a sessão não se
    -- identifica no provider.
    (provider = 'email'      and email_address        is not null)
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
    -- (migration 9732) o SMS: a rota genérica de canal arquiva o corpo cru
    -- com o provider da sessão antes de conferir a assinatura.
    'twilio',
    -- (migration 0601) os provedores de cobrança do revendedor. A linha deles
    -- nasce com organization_id nulo e corpo {id,type}: é ponteiro, nunca o
    -- corpo do provedor, e fica invisível ao tenant pela própria policy.
    -- (migration 9418) o Efi Bank entra no mesmo encaixe (issue #4056).
    'stripe', 'asaas', 'efi',
    -- (migration 9342, #3486) o robô do Telegram. Sem ele aqui, todo update do
    -- robô logava "não consegui abrir a linha" e o corpo cru não era guardado
    -- (medido na prova de tela). O corpo do update não carrega o token.
    'telegram',
    -- (migration 9714, #5315) a Loja Integrada entra como provedor próprio.
    'loja_integrada',
    -- (migration 9760, #5853) o conector nativo da Yampi.
    'yampi',
    -- (migration 9780, #1121) o e-mail de atendimento: a trilha do webhook de
    -- entrada nascerá com provider = 'email'. A rota ainda não aceita o canal
    -- (transporte de entrada é fatia posterior da issue); o valor entra agora
    -- para o vocabulário não abrir outra migration quando a rota chegar.
    'email'
  ));
end
$x$;

do $x$
begin
alter table public.conversations drop constraint if exists conversations_channel_check;
alter table public.conversations add constraint conversations_channel_check
  check (channel in ('whatsapp', 'instagram', 'facebook', 'telegram', 'sms', 'webchat', 'tiktok', 'youtube', 'email'));
end
$x$;

-- Um endereço de e-mail ATIVO por organização: duas sessões com a mesma caixa
-- disputariam o webhook de entrada e misturariam as caixas de entrada.
create unique index if not exists channel_sessions_email_address_org_ativo_unique
  on public.channel_sessions (organization_id, email_address)
  where archived_at is null and email_address is not null;

comment on column public.channel_sessions.email_address is
  'E-mail da caixa conectada (canal email, #1121). É o From:/Reply-To: do envio pela conta Resend da organização e o sessionRef do provider. Espelhado em lib/channels/session-ref.ts.';
comment on index public.channel_sessions_email_address_org_ativo_unique is
  'Um endereço de e-mail ativo por organização (#1121): duas sessões com a mesma caixa disputariam o webhook de entrada.';

notify pgrst, 'reload schema';
