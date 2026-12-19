-- manifest: **O custo do produto é lido pelo servidor, com a regra de papel da proposta.** `authenticated` deixa de ter SELECT na tabela `catalog_products` e passa a ter SELECT coluna a coluna, em todas menos `custo_cents`. Gestor ou acima recebe o custo pelas rotas e pela tela de Produtos, que o leem no servidor depois de conferir o papel (`lib/catalogo/custo-do-produto.ts`). A lista de colunas é lida do catálogo do Postgres, então o bloco reaplicado alcança coluna nova. Escrita não muda: INSERT, UPDATE e DELETE seguem pelas policies de `manager`.

-- O CUSTO DO PRODUTO É LIDO PELO SERVIDOR, NÃO PELA SESSÃO.
--
-- A régua (gestor ou acima vê o custo) é a da margem da proposta. A RLS de
-- `catalog_products` decide LINHA, e o custo é COLUNA: a régua só vale no
-- banco com privilégio por coluna. Revogar só a coluna não basta enquanto
-- houver SELECT na tabela, e o REVOKE da tabela leva junto os SELECT por
-- coluna — por isso a ordem é revogar a tabela e conceder coluna a coluna.
--
-- A lista vem de `pg_attribute`, não é escrita aqui: reaplicado pelo
-- `update.sh`, o bloco alcança coluna que outro bloco tenha criado. Coluna
-- criada DEPOIS deste bloco numa instalação nova nasceria sem SELECT para a
-- sessão.
--
-- ⚠️ REGRA PARA QUEM VEM DEPOIS: toda coluna nova em `catalog_products` leva,
-- na MESMA migration (e no mesmo bloco do baseline),
--     grant select (<coluna>) on public.catalog_products to authenticated;
-- Exceção: coluna de custo ou de outro dado restrito ao gestor fica SEM o
-- grant, e entra na lista de exclusão deste bloco (`array[...]` abaixo) e em
-- `RESTRITAS_AO_GESTOR` da cerca `tests/unit/coluna-nova-do-catalogo-tem-grant.test.ts`.
-- Fora do array, a reaplicação deste bloco pelo update.sh concederia a coluna.
do $$
declare
  colunas text;
begin
  if to_regrole('authenticated') is null then
    return;
  end if;
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum)
    into colunas
    from pg_attribute a
   where a.attrelid = 'public.catalog_products'::regclass
     and a.attnum > 0
     and not a.attisdropped
     -- Coluna restrita ao gestor entra NESTA lista (e em RESTRITAS_AO_GESTOR da
     -- cerca): este bloco roda a cada update.sh e concede todo o resto.
     and a.attname <> all (array['custo_cents']);
  revoke select on public.catalog_products from authenticated;
  execute format('grant select (%s) on public.catalog_products to authenticated', colunas);
end $$;
