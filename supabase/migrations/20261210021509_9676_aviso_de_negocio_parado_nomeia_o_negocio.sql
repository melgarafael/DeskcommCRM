-- manifest: O aviso de negócio parado passa a carregar QUAIS negócios o geraram (#5238). `agent_inbox_items.negocios jsonb not null default '[]'` guarda a lista `[{id}]` do aviso agrupado: um item continua sendo UM aviso — o lote não vira N alertas —, e a Central lê a lista para linkar cada negócio. SÓ o id: nome e etapa do negócio são resolvidos AO VIVO, na leitura autenticada (`lib/ai/inbox-destino.ts`), porque jsonb gravado não é alcançado pela cascata de anonimização da LGPD — nome aqui sobreviveria ao pedido de esquecimento do titular. Vazio = aviso de um negócio só, cuja identidade segue em `ref_kind`/`ref_id`. Idempotente (`add column if not exists`); espelho no apêndice do baseline, imediatamente antes do bloco da cascata 9243.

alter table public.agent_inbox_items
  add column if not exists negocios jsonb not null default '[]'::jsonb;

comment on column public.agent_inbox_items.negocios is
  'Ids dos negócios citados por um aviso da Central (#5238), no formato [{id}]. SÓ o id: nome e etapa são lidos ao vivo (crm_leads.title + crm_stages.name), porque a cascata de anonimização da LGPD não alcança jsonb gravado e um nome guardado aqui sobreviveria à anonimização do titular. Vazio quando o alvo único já está em ref_kind/ref_id. É a lista que a Central usa para linkar cada negócio direto, em vez de mandar a pessoa procurá-lo no Radar.';
