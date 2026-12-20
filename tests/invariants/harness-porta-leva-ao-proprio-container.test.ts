import { execFileSync } from "node:child_process";

import pg from "pg";
import { describe, expect, it } from "vitest";

import { containerDoWorker } from "../db/container-do-worker";

/**
 * O invariante do HARNESS com `TEST_DB_WORKERS=N` (#6010): a PORTA que este
 * worker recebeu leva ao MESMO container em que o setupFile recriou o banco.
 *
 * Os arquivos desta suíte falam com o banco por dois caminhos: `docker exec` no
 * `TEST_DB_CONTAINER` (o reset do setupFile, os seeds) e TCP em
 * `TEST_DB_PORT` (os `pg.Pool`, 340 arquivos). Se o setupFile trocasse só o
 * container, o reset sairia no container certo e as conexões cairiam no de
 * outro worker — dois workers no mesmo banco, a colisão da #207 voltando sem
 * erro nenhum.
 *
 * A prova não depende de nome nem de porta: cada container nasce do seu próprio
 * `initdb`, e o `system_identifier` do `pg_control_system()` é dele. Lido pelos
 * dois caminhos, tem de bater; e, com N > 1, não pode ser o de nenhum outro
 * container da rodada (senão a primeira asserção passaria por vacuidade).
 *
 * Com um container só (o padrão), a primeira asserção vale igual.
 */

const SQL = "select system_identifier::text from pg_control_system()";

// Pelo `pg_controldata`, sem abrir sessão em banco nenhum. Com N workers, o
// `postgres` dos OUTROS containers é recriado pelo setupFile deles a cada
// arquivo, e um `psql -d postgres` ali cai no intervalo entre o drop e o create:
// medido no ubuntu-latest com N=4 (#6613, run 50353062869), `database "postgres"
// does not exist`. Conectar no template1 trocaria o erro de lado: segurar o
// template1 faz falhar o `create database` sem template dos testes do vizinho.
function peloContainer(container: string): string {
  const saida = execFileSync("docker", ["exec", container, "pg_controldata"], { encoding: "utf8" });
  return /^Database system identifier:\s*(\d+)$/m.exec(saida)?.[1] ?? "";
}

async function pelaPorta(porta: string): Promise<string> {
  const cliente = new pg.Client({
    host: "127.0.0.1",
    port: Number(porta),
    user: "postgres",
    password: "postgres",
    database: "postgres",
  });
  await cliente.connect();
  try {
    const { rows } = await cliente.query<{ system_identifier: string }>(SQL);
    return rows[0]?.system_identifier ?? "";
  } finally {
    await cliente.end();
  }
}

const container = process.env.TEST_DB_CONTAINER;
const porta = process.env.TEST_DB_PORT;
if (!container || !porta) {
  throw new Error("TEST_DB_CONTAINER/TEST_DB_PORT ausentes — rode via `pnpm test:db`.");
}
const pool = process.env.TEST_DB_POOL;

describe("harness — a porta do worker leva ao container do worker (#6010)", () => {
  it("o banco que a porta alcança é o do container onde o setupFile fez o reset", async () => {
    const meu = peloContainer(container);
    expect(meu).toMatch(/^\d+$/);
    expect(await pelaPorta(porta)).toBe(meu);
  });

  it.skipIf(!pool)("com N containers, nenhum outro da rodada é este (a asserção acima não é vacuidade)", () => {
    const pares = (pool ?? "").trim().split(/\s+/);
    const meu = peloContainer(container);
    const outros = pares
      .map((_, i) => containerDoWorker(pool, String(i + 1)))
      .filter((p) => p !== null && p.container !== container)
      .map((p) => peloContainer((p as { container: string }).container));
    expect(outros).toHaveLength(pares.length - 1);
    expect(outros.every((o) => /^\d+$/.test(o))).toBe(true);
    expect(outros).not.toContain(meu);
  });
});
