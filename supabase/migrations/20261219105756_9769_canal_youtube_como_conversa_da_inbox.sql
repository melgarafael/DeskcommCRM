-- manifest: o comentário lido do YouTube vira conversa na Inbox (#5756): `conversations.channel` passa a aceitar `youtube`, o motivo declarado no catálogo (`comentarios: true`, `inbox: false`). Sem isso o consumidor `ingerirComentariosDoVideo` leria o comentário e morreria no patch da conversa com 23514 — a tela prometeria leitura e a Inbox ficaria vazia.
--
-- ─── O que entra ───────────────────────────────────────────────────────────
--
--   1. `'youtube'` em `conversations_channel_check`. É a ÚNICA mudança de
--      schema. O contato do autor usa `social_identity`
--      (`youtube:<conta>:<participante>`, a mesma forma das outras redes) e a
--      sessão já é `zernio_social` com `metadata.social_platform = 'youtube'`,
--      então `channel_sessions` não muda.
--   2. Nenhuma coluna, função ou política nova. A conversa do comentário nasce
--      pela RPC já existente (`fn_upsert_wa_conversation`) e recebe canal,
--      thread, `bot_silenced_until = 'infinity'` (IA desligada em comentário) e
--      metadata pelo `fn_conversation_patch` da 9716. A regra de publicação
--      pública (gerente para cima) mora em `lib/channels/social/publicacao-publica.ts`.
--
-- O teste `canal-da-conversa-banco-x-catalogo` exige que o CHECK e o catálogo
-- andem juntos: por isso a derivação de `CANAIS_DE_CONVERSA` lê
-- `inbox || comentarios` e esta migration sai no mesmo PR.
--
-- ─── Reaplicação ───────────────────────────────────────────────────────────
--
-- drop + add dentro de um bloco `do` (o `update.sh` roda sem `ON_ERROR_STOP`: um
-- drop solto sem o add deixaria a tabela sem guarda). Todo valor que existe hoje
-- em `conversations.channel` está na lista nova, então o `add` não reprova dado
-- antigo.

do $x$
begin
  alter table public.conversations drop constraint if exists conversations_channel_check;
  alter table public.conversations add constraint conversations_channel_check
    check (channel in ('whatsapp', 'instagram', 'facebook', 'telegram', 'sms', 'webchat', 'tiktok', 'youtube'));
end
$x$;
