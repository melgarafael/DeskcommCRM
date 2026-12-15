-- manifest: permite configurar itens e condições por modelo preservando os modelos existentes
alter table public.proposal_templates
  add column if not exists mostrar_itens boolean not null default true,
  add column if not exists mostrar_condicoes boolean not null default true;
notify pgrst, 'reload schema';
