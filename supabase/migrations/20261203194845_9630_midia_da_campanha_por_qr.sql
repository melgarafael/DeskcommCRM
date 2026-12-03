-- manifest: mídia opcional (imagem, vídeo ou PDF) na campanha do número por QR (#5310), por referência ao Storage da organização.
-- 9630 — a campanha por QR aceita UMA mídia (#5310)
-- Renumerada de 9601 para ficar acima da última migration da main (9629):
-- a CLI do Supabase não aplica carimbo anterior ao da última já aplicada.
--
-- Número por QR manda texto livre; o arquivo NÃO entra no corpo nem no código
-- da campanha: ela guarda a referência `{org}/campaigns/<uuid>.<ext>` no bucket
-- privado das mídias, e o servidor confere a posse ao gravar e ao assinar a URL
-- do envio (`lib/campanhas/midia.ts`).
--
-- O CHECK amarra a mídia ao modo `text`: o número oficial continua no modelo
-- aprovado, cuja mídia é o cabeçalho do próprio modelo. E o caminho tem de
-- estar sob a pasta DESTA organização — mídia de conversa ou de outra
-- organização não entra nem por escrita direta no banco.

alter table public.campaigns
  add column if not exists midia_storage_path text,
  add column if not exists midia_media_mime text,
  add column if not exists midia_media_size_bytes bigint;

alter table public.campaigns
  drop constraint if exists campaigns_midia_so_no_texto_check;
alter table public.campaigns
  add constraint campaigns_midia_so_no_texto_check check (
    (midia_storage_path is null and midia_media_mime is null and midia_media_size_bytes is null)
    or (
      midia_storage_path is not null
      and midia_media_mime is not null
      and midia_media_size_bytes is not null
      and midia_media_size_bytes > 0
      and message_mode = 'text'
      and midia_storage_path like organization_id::text || '/campaigns/%'
      and position('..' in midia_storage_path) = 0
    )
  );

comment on column public.campaigns.midia_storage_path is
  'Referência da mídia da campanha por QR no bucket whatsapp-media, sob {org}/campaigns/. NULL = campanha só de texto (#5310).';
comment on column public.campaigns.midia_media_mime is
  'MIME farejado dos bytes pela rota de upload; a régua de tipo e tamanho é a da Prospecção (#5310).';
comment on column public.campaigns.midia_media_size_bytes is
  'Tamanho do arquivo gravado pela rota de upload, conferido contra o teto do tipo (#5310).';
