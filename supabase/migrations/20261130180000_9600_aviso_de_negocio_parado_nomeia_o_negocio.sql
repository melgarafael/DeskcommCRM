-- manifest: O aviso de negócio parado passa a carregar QUAIS negócios o geraram (#5238). `agent_inbox_items.negocios jsonb not null default '[]'` guarda a lista `[{id, nome, etapa}]` do aviso agrupado: um item continua sendo UM aviso — o lote não vira N alertas —, e a Central lê a lista para nomear e linkar cada negócio. Vazio = aviso de um negócio só, cuja identidade segue em `ref_kind`/`ref_id`. Idempotente (`add column if not exists`); espelho no fim do baseline, antes do `notify pgrst`.

alter table public.agent_inbox_items
  add column if not exists negocios jsonb not null default '[]'::jsonb;

comment on column public.agent_inbox_items.negocios is
  'Negócios citados por um aviso da Central (#5238), no formato [{id, nome, etapa}]. Um aviso agrupado cita todos (nome e etapa de cada um); vazio quando o alvo único já está em ref_kind/ref_id. É a lista que a Central usa para linkar cada negócio direto, em vez de mandar a pessoa procurá-lo no Radar.';
