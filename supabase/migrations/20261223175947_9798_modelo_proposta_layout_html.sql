-- manifest: permite layout HTML por modelo e imagens privadas da organização, sem acesso externo no renderizador
alter table public.proposal_templates add column if not exists layout_html text;
-- Só o service_role lê/grava pela aplicação; nenhum acesso direto a objetos.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proposta-layouts', 'proposta-layouts', false, 5242880,
  array['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
notify pgrst, 'reload schema';
