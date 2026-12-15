-- manifest: permite guardar por modelo o layout HTML personalizado da empresa
alter table public.proposal_templates add column if not exists layout_html text;
notify pgrst, 'reload schema';
