-- manifest: #5326 — o material da empresa aceita vídeo: o bucket `crm-materiais` ganha MP4/3GP/MOV e a linha ganha o teto de 16 MB do WhatsApp (o do canal, não o do bucket)
--
-- ─── O que a #5326 pede ─────────────────────────────────────────────────────
--
-- O agente precisa mandar o depoimento em vídeo na conversa, como ARQUIVO, e
-- não como link. O caminho de envio já existe (#4129, `send_message` com
-- `material_id`) e o transporte já entrega `type = 'video'`; o que faltava era
-- o cadastro conseguir GUARDAR o arquivo. Dois pontos, os dois no banco:
--
-- 1. `storage.buckets.allowed_mime_types` do `crm-materiais` não tinha NENHUM
--    MIME de vídeo (9222 + 9356 só têm documento, imagem e XML). O upload
--    morria no Storage, antes de qualquer código da aplicação rodar — o mesmo
--    defeito silencioso que a 9356 fechou para o XML. `update` idempotente da
--    lista, não `insert ... on conflict`: o bucket já existe em todo clone.
--
-- 2. O teto do vídeo é o do WhatsApp (16 MB, `MAX_VIDEO_BYTES` em
--    `lib/messaging/media/types.ts`), não o do bucket (50 MB): acima de 16 MB o
--    provider recusa DEPOIS de o arquivo já ter sido copiado para a pasta da
--    conversa, e o cliente fica com a promessa sem o vídeo. O CHECK repete a
--    régua de `lib/materiais/materiais.ts` no banco, que é a última linha de
--    defesa para quem grava a linha pelo PostgREST.
--
-- ÁUDIO continua fora, de propósito: nota de voz tem outro caminho e não é
-- material da empresa (`tipoDeMaterial` segue recusando).
--
-- Idempotente: reaplicar reescreve a mesma lista e recria a mesma constraint.

update storage.buckets
   set allowed_mime_types = array[
     'image/jpeg',
     'image/png',
     'image/webp',
     'image/gif',
     'application/pdf',
     'application/msword',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.ms-excel',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     'application/vnd.ms-powerpoint',
     'application/vnd.openxmlformats-officedocument.presentationml.presentation',
     'text/plain',
     'text/csv',
     'application/zip',
     'application/xml',
     'text/xml',
     'video/mp4',
     'video/3gpp',
     'video/quicktime'
   ]
 where id = 'crm-materiais';

-- A troca da constraint vai num bloco DO, igual ao espelho no baseline.sql: lá
-- o update.sh roda sem ON_ERROR_STOP, e drop/add soltos podiam deixar a tabela
-- sem guarda se o add falhasse. Aqui a transação do runner já cobriria; o bloco
-- mantém os dois artefatos com o mesmo texto.
do $video5326$
begin
  alter table public.crm_materiais
    drop constraint if exists crm_materiais_video_no_teto_do_whatsapp;
  alter table public.crm_materiais
    add constraint crm_materiais_video_no_teto_do_whatsapp
    check (mime not like 'video/%' or tamanho <= 16777216);
end
$video5326$;
