-- manifest: **Banco externo — a loja WooCommerce pela chave de leitura da API.** O CHECK `external_db_connections_db_type_valido` passa a aceitar `woocommerce_api`: a mesma receita de produtos respondida pela API REST da loja, para quem não consegue liberar o MySQL na hospedagem. Sem coluna nem tabela nova; nenhuma linha existente muda. A chave e o segredo moram juntos na senha cifrada; `username` guarda só o fim da chave, porque a view `_safe` o mostra à empresa inteira.

-- Migration 9862 — motor `woocommerce_api` no banco externo.
--
-- Não é um banco: é a loja lida por HTTPS (`lib/external-db/dialetos/woocommerce/`).
-- Mora na mesma tabela porque a pergunta do agente, a receita, a auditoria e a tela
-- são as mesmas; só o caminho até os produtos muda.
--
-- Idempotente: drop + add no mesmo bloco DO; o `baseline.sql` traz o mesmo CHECK no
-- bloco da migration 0691.

do $$
begin
  alter table public.external_db_connections
    drop constraint if exists external_db_connections_db_type_valido;

  alter table public.external_db_connections
    add constraint external_db_connections_db_type_valido
      check (db_type in ('postgres', 'mysql', 'oracle', 'woocommerce_api'));
end $$;

comment on column public.external_db_connections.db_type is
  'Motor do banco externo: postgres | mysql | oracle | woocommerce_api (a loja pela chave da API, sem SQL). Imutável depois de criada (trocar de motor = apagar e criar). Vocabulário espelhado em TipoBanco (lib/external-db/types.ts).';
