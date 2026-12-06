-- manifest: `contacts.avatar_source` ('whatsapp' | 'manual') marca de onde veio a foto do contato — e é o que impede o cron de refresh de sobrescrever a imagem que a equipe colocou de propósito.
--
-- ─── O DEFEITO ─────────────────────────────────────────────────────────────
--
-- A foto do contato chega por UM caminho só: o cron `contact-avatars` baixa a
-- imagem do WhatsApp e grava em `<org>/avatars/<contato>.jpg` com `upsert`, num
-- caminho estável por contato. Quem não tem foto no WhatsApp — o caso da maior
-- parte dos contatos de prospecção, dos leads vindos de formulário e dos
-- fornecedores — fica com as iniciais, e a ficha não oferece porta nenhuma para
-- colocar uma imagem.
--
-- Uma imagem colocada à mão sem esta coluna seria APAGADA na varredura
-- seguinte: o cron não pergunta de quem é o arquivo, ele reescreve o caminho
-- estável a cada `AVATAR_REFRESH_DAYS`. Guardar a imagem e não guardar a ORIGEM
-- é guardar metade — o refresh devolveria o contato ao estado anterior sem
-- ninguém ter pedido, e o operador concluiria (com razão) que a tela não salva.
--
-- ─── POR QUE A COLUNA, E NÃO UM CAMINHO DIFERENTE ──────────────────────────
--
-- O caminho diferente resolve a sobrescrita do ARQUIVO, mas não a da LINHA:
-- `avatar_storage_path` é uma coluna só, e o cron a reescreve. Além disso a
-- tela precisa saber o que mostrar ("esta foto foi a equipe que colocou") e a
-- operação precisa saber o que o refresh pode tocar. Origem é estado do
-- contato, não detalhe de armazenamento: fica em coluna própria.
--
-- Aditiva e idempotente: `add column if not exists` com default `'whatsapp'`,
-- que é o estado de TODA linha existente (nenhuma foto do produto tem outra
-- origem hoje). Sem backfill, sem reescrita de linha, sem lock longo.
-- O vocabulário é fechado por CHECK: 'manual' precisa ser reconhecível sem
-- ambiguidade, e um terceiro valor no futuro entra com migration própria —
-- é o mesmo critério de `ai_agent_versions.voz_quando` (migration 9657).

alter table public.contacts
  add column if not exists avatar_source text not null default 'whatsapp';

alter table public.contacts
  drop constraint if exists contacts_avatar_source_check;

alter table public.contacts
  add constraint contacts_avatar_source_check
  check (avatar_source in ('whatsapp', 'manual'));

comment on column public.contacts.avatar_source is
  'Origem da foto de perfil: whatsapp = baixada pelo cron de refresh (padrão); manual = enviada pela equipe. O cron só revisita quem está em whatsapp.';
