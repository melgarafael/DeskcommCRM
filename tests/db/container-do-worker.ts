/**
 * Qual container este worker do vitest usa, quando `pnpm test:db` roda com
 * `TEST_DB_WORKERS=N` (N > 1).
 *
 * O scripts/test-db.sh sobe N containers e passa `TEST_DB_POOL` como
 * "container:porta container:porta …", na ordem 1..N. O vitest dá a cada worker
 * um `VITEST_POOL_ID` de 1 a `maxWorkers`, e dois workers vivos nunca têm o mesmo
 * (vitest 4: o pool reserva o id ao abrir o worker e só o devolve ao fechar).
 * Como o script passa `--maxWorkers=N`, o id N aponta para o N-ésimo container.
 *
 * Fora da faixa, RECUSA. Cair num container "padrão" poria dois workers no mesmo
 * banco, que é a colisão de fixture da issue #207 voltando calada. O vitest
 * devolve id 0 quando não há id livre, e é por isso que o 0 também é recusado.
 *
 * Sem `TEST_DB_POOL` (o caminho de sempre, um container só) devolve null e quem
 * chamou segue com `TEST_DB_CONTAINER`/`TEST_DB_PORT` como estão.
 */
export function containerDoWorker(
  pool: string | undefined,
  poolId: string | undefined,
): { container: string; porta: string } | null {
  if (!pool || !pool.trim()) return null;

  const pares = pool.trim().split(/\s+/);
  const id = Number(poolId);
  if (!Number.isInteger(id) || id < 1 || id > pares.length) {
    throw new Error(
      `VITEST_POOL_ID=${String(poolId)} fora de 1..${pares.length}: este worker não tem container próprio. ` +
        "O scripts/test-db.sh passa --maxWorkers igual ao número de containers; rode por `pnpm test:db`.",
    );
  }

  const item = pares[id - 1] ?? "";
  const [container, porta, ...resto] = item.split(":");
  if (!container || !porta || resto.length > 0) {
    throw new Error(`TEST_DB_POOL malformado no item ${id}: '${item}' (esperado container:porta)`);
  }
  return { container, porta };
}
