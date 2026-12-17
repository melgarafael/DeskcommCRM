-- manifest: **O catálogo ganha item com data: `catalog_products.inicio_em` e `fim_em` (#5149, fatia 1).** Casa de shows, bar com música ao vivo, teatro e restaurante com programação respondem "o que tem hoje, no fim de semana, nesta semana, no mês" — e o catálogo não tinha noção de data. Duas colunas opcionais (`timestamptz`, sem default e sem backfill): `inicio_em` é o início do show/sessão, `fim_em` é o fim de temporada/exposição quando o item dura mais que um instante. Quem não manda nenhuma das duas continua com o item de loja comum, intocado. A leitura por período (`crm_list_dated_items` + `lib/catalogo/periodo.ts`) resolve os períodos no fuso da organização (`organizations.timezone`) em código. Check de coerência (`fim_em >= inicio_em` quando as duas existem) e índice parcial `(organization_id, inicio_em)` where `inicio_em is not null and ativo` para a varredura do período. Aditiva e idempotente.
--
alter table public.catalog_products
  add column if not exists inicio_em timestamptz,
  add column if not exists fim_em timestamptz;

do $catalogo_item_datado$
begin
  alter table public.catalog_products drop constraint if exists catalog_products_fim_depois_do_inicio;
  alter table public.catalog_products
    add constraint catalog_products_fim_depois_do_inicio
    check (fim_em is null or inicio_em is null or fim_em >= inicio_em);
end
$catalogo_item_datado$;

create index if not exists idx_catalog_products_org_inicio_ativo
  on public.catalog_products (organization_id, inicio_em)
  where inicio_em is not null and ativo;

comment on column public.catalog_products.inicio_em is
  'Início do item datado (show, sessão, programação) — #5149. Nulo = item de loja comum.';
comment on column public.catalog_products.fim_em is
  'Fim do item datado (temporada/exposição), opcional — #5149.';

notify pgrst, 'reload schema';
