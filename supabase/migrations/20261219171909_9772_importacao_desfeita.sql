-- manifest: **Desfazer uma importação (A24).** `import_batches` ganha `undone_at` e `undone_by`: o lote desfeito fica registrado (quando e por quem), e a tela de importações o mostra como "Desfeita". Só acrescenta duas colunas opcionais; nenhuma política, função ou dado existente muda.
--
-- Quem apaga o que o lote criou é a rota `POST /api/v1/imports/[id]/undo` (administrador,
-- com o cliente de serviço e `organization_id` em cada consulta). Estas colunas só marcam o fim.
alter table public.import_batches add column if not exists undone_at timestamptz;
alter table public.import_batches add column if not exists undone_by uuid references auth.users(id) on delete set null;
