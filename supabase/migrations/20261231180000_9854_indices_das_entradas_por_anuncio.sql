-- manifest: Índices para a leitura de "Entradas por anúncio" (#6424): cliques da Meta por organização e data do clique, e os do Google por organização e data do consumo (`matched_at`), sem varrer o acervo inteiro.
create index if not exists meta_ctwa_click_dispatches_org_captured_idx
  on public.meta_ctwa_click_dispatches (organization_id, captured_at desc);

-- Só o clique consumido entra no relatório, no mês do consumo; o índice parcial ignora o vestíbulo
-- de tokens ainda não casados (e cliques que nunca viraram conversa).
create index if not exists google_ads_click_refs_org_matched_idx
  on public.google_ads_click_refs (organization_id, matched_at desc)
  where matched_at is not null;
