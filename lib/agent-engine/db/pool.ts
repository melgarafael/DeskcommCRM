/**
 * Pool do Postgres do harness (SQL cru tipado, sem ORM — stack.md §1/§3).
 * A URL vem do env (SUPABASE_DB_URL), nunca hardcoded.
 *
 * Backend morrendo (blip/restart do Postgres) emite 'error' sem handler e
 * derruba o processo — pitfall canônico do pg, em DUAS formas:
 *   1. cliente OCIOSO no pool → o Pool re-emite 'error' (doc do pg-pool);
 *   2. cliente EM CHECKOUT sem query ativa (ex.: entre BEGIN e a próxima query
 *      de uma transação) → o 'error' sai no próprio Client, que fica SEM
 *      listener (pg-pool remove o idleListener no acquire).
 * Por isso o seam anexa um listener POR CLIENTE (evento 'connect', 1x por
 * conexão nova, sobrevive a checkout/release) — ele cobre as duas formas e
 * loga estruturado; o pool se recupera sozinho criando conexões novas.
 * `onError` injetável mantém o log no logger do consumidor (main.ts passa o
 * seu); o default usa o logger estruturado de obs/ para que NENHUM consumidor
 * do seam (testes, scripts) fique exposto ao crash.
 */
import pg from 'pg';

import { createLogger } from '../obs/logger';

export const QUERY_TIMEOUT_MS = 60_000;
const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

/** Os parâmetros com que a própria URL decide o TLS (`pg-connection-string`). */
const TLS_NA_URL = /^(ssl|sslmode|sslcert|sslkey|sslrootcert|sslnegotiation|uselibpqcompat)$/i;

/**
 * TLS na conexão com a nuvem do Supabase (direta e pooler), que atende os dois.
 *
 * Só completa o que não foi dito: URL com parâmetro de TLS, ou `PGSSLMODE` no
 * ambiente, decidem sozinhos; e banco próprio (localhost, rede do compose, outro
 * provedor) segue o que a URL diz, porque pode não ter TLS. A cadeia do Supabase
 * não está na lista padrão do Node, então quem quer conferir o certificado
 * declara a CA e `sslmode=verify-full` (ver `.env.example`).
 */
export function tlsDaNuvemDoSupabase(databaseUrl: string): { rejectUnauthorized: false } | undefined {
  if (process.env.PGSSLMODE) return undefined;
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return undefined; // forma que só o pg entende: ele decide
  }
  if ([...url.searchParams.keys()].some((chave) => TLS_NA_URL.test(chave))) return undefined;
  // `?host=` vence o host da URL no pg.
  const host = (url.searchParams.get('host') || url.hostname).toLowerCase();
  return /\.supabase\.(co|com|in)$/.test(host) ? { rejectUnauthorized: false } : undefined;
}

export function createPool(
  databaseUrl: string,
  onError?: (err: Error) => void,
): pg.Pool {
  // Knob opcional DB_POOL_MAX (env.ts Zod): teto de conexões por pool. Sem ele, o
  // pg decide (default 10) — o caso de produção. Os testes rodam em paralelo (N
  // pools × maxForks), então setam um teto baixo para não estourar max_connections
  // do servidor (invariante do vitest.config.ts). PII fora daqui: só o número.
  const raw = process.env.DB_POOL_MAX;
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  const max = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  // Socket MUDO (restart do Postgres/pooler sem FIN chegar) não emite 'error':
  // a query fica pendurada para sempre e quem a espera para junto — o laço do
  // drain da IA ficou dias parado assim com o healthz dizendo ok. O teto de
  // leitura faz a query falhar (o pool descarta o cliente) e o keepAlive faz o
  // SO perceber a conexão ociosa morta antes de ela ser reusada.
  // Sem `connectionTimeoutMillis` de propósito: no pg-pool ele também limita a
  // ESPERA NA FILA do pool cheio ('timeout exceeded when trying to connect'), e
  // aqui a fila é esperada no pico (before-send segura conexão durante lock,
  // throttle e envio; inbound-turn e get-lead-context contam com "espera, não
  // erro"). O socket mudo já é fechado pelas duas peças acima.
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: tlsDaNuvemDoSupabase(databaseUrl),
    max,
    query_timeout: QUERY_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
  });
  const handler =
    onError ??
    ((err: Error): void => {
      // mesma disciplina de errMsg do main.ts: 1ª linha truncada, PII fora
      const error = (err.message.split('\n', 1)[0] ?? '').slice(0, 300);
      createLogger().error('pool: conexão caiu — recria no próximo uso', { error });
    });
  pool.on('connect', (client) => client.on('error', handler));
  // Guarda contra crash na re-emissão do Pool (forma 1). NÃO loga: o mesmo erro
  // já passou pelo listener por-cliente acima (o pg-pool só re-emite 'error' de
  // cliente ocioso, e o 'error' do Client dispara os dois listeners em ordem).
  pool.on('error', () => undefined);
  return pool;
}
