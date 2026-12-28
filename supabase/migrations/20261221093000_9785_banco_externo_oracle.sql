-- manifest: **O banco externo aceita Oracle em modo somente leitura (issue #6428, fatia 1 — leitura).** O CHECK `external_db_connections_db_type_valido` passa de `('postgres','mysql')` para `('postgres','mysql','oracle')`; o motor `oracle` usa o driver thin `oracledb` (sem Oracle Instant Client), lê `ALL_TABLES`/`ALL_VIEWS`/`ALL_TAB_COLUMNS` pelo owner em maiúsculas e executa cada leitura depois de `SET TRANSACTION READ ONLY`. Sem coluna ou tabela nova; nenhuma linha existente muda. Escrita controlada, catálogo de operações, credencial separada e receitas no Oracle ficam FORA desta fatia por decisão do mantenedor (`receita_nao_suportada_no_motor`, como o PostgreSQL). Gates: `lib/external-db/schemas.test.ts`, `lib/external-db/dialetos/oracle/*.test.ts`, `lib/external-db/drivers.test.ts` e `tests/invariants/vocabulario-banco-x-typescript.test.ts` via `pnpm test:db`; `baseline.sql` reflete o CHECK no bloco da 0691.

-- Migration 9785 — motor Oracle em modo leitura no banco externo (issue #6428, fatia 1).
--
-- Motivo: o CHECK de `external_db_connections.db_type` só aceitava postgres e
-- mysql. O driver Oracle (thin, sem Instant Client) e o dialeto de leitura já
-- estão em `lib/external-db/dialetos/oracle/`; esta migration amplia o
-- vocabulário para aceitar `oracle` sem criar coluna nem tabela e sem alterar
-- nenhuma linha existente.
--
-- Escrita controlada, catálogo de operações, credencial separada e receitas no
-- Oracle ficam FORA desta fatia por decisão do mantenedor: o motor responde
-- `receita_nao_suportada_no_motor` para receitas e só executa SELECT após
-- `SET TRANSACTION READ ONLY`.
--
-- Gates: `lib/external-db/schemas.test.ts`,
-- `tests/invariants/vocabulario-banco-x-typescript.test.ts` (Postgres real via
-- `pnpm test:db`, com o CHECK lido por `pg_get_constraintdef`) e os testes do
-- dialeto Oracle em `lib/external-db/dialetos/oracle/`.
--
-- Idempotente: drop + add da constraint no mesmo bloco DO; o `baseline.sql`
-- reflete o mesmo CHECK no bloco da migration 0691.

do $$
begin
  alter table public.external_db_connections
    drop constraint if exists external_db_connections_db_type_valido;

  alter table public.external_db_connections
    add constraint external_db_connections_db_type_valido
      check (db_type in ('postgres', 'mysql', 'oracle'));
end $$;

comment on column public.external_db_connections.db_type is
  'Motor do banco externo: postgres | mysql | oracle. Imutável depois de criada (trocar de motor = apagar e criar). Vocabulário espelhado em TipoBanco (lib/external-db/types.ts).';
