-- manifest: #7242 — o material da empresa aceita os mesmos compactados do Inbox: o bucket `crm-materiais` ganha .rar, .7z, .tar, .gz e o mime legado do .zip no Windows
--
-- ─── Por quê ────────────────────────────────────────────────────────────────
--
-- O #7242 amplia `DOCUMENT_MIMES` (`lib/messaging/media/upload-validation.ts`)
-- com oito tipos de arquivo compactado. O bucket do material da empresa promete
-- a MESMA lista (`tests/invariants/crm-materiais-rls.test.ts` compara as duas):
-- sem este update, um material `.rar` seria aceito pelo código e recusado pelo
-- Storage, antes de qualquer código da aplicação rodar. É o defeito que a 9356
-- fechou para o XML e a 9647 para o vídeo.
--
-- A lista é a da 9647, inteira, mais os oito. `update` idempotente, não
-- `insert ... on conflict`: o bucket já existe em todo clone. Nenhuma
-- constraint muda.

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
     'application/x-zip-compressed',
     'application/vnd.rar',
     'application/x-rar-compressed',
     'application/x-rar',
     'application/x-7z-compressed',
     'application/x-tar',
     'application/gzip',
     'application/x-gzip',
     'application/xml',
     'text/xml',
     'video/mp4',
     'video/3gpp',
     'video/quicktime'
   ]
 where id = 'crm-materiais';
