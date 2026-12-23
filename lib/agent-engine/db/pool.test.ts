/**
 * Socket MUDO não pode pendurar quem espera a query.
 *
 * O servidor falso faz o handshake do Postgres e depois engole a query sem
 * responder nem fechar — o que o worker viu quando o Supabase reiniciou: o
 * laço do drain da IA ficou dias esperando uma query que nunca voltou. Sem o
 * teto de leitura, este teste estoura o timeout do vitest em vez de reprovar.
 */
import net from 'node:net';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPool, QUERY_TIMEOUT_MS, tlsDaNuvemDoSupabase } from './pool';

function servidorMudo(): Promise<{ porta: number; queryChegou: Promise<void>; fechar: () => void }> {
  let avisar: () => void = () => undefined;
  const queryChegou = new Promise<void>((resolve) => (avisar = resolve));
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    let handshake = false;
    socket.on('data', (buf) => {
      if (!handshake) {
        handshake = true;
        // AuthenticationOk + ReadyForQuery('I')
        socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
        return;
      }
      if (buf[0] === 0x51) avisar(); // 'Q' — e nunca responde
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        porta: port,
        queryChegou,
        fechar: () => {
          for (const s of sockets) s.destroy();
          server.close();
        },
      });
    });
  });
}

describe('createPool', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('falha a query num socket mudo em vez de esperar para sempre', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const srv = await servidorMudo();
    const pool = createPool(`postgres://teste@127.0.0.1:${srv.porta}/db`, () => undefined);
    try {
      const resultado = pool.query('select 1').then(
        () => 'respondeu',
        (err: Error) => err.message,
      );
      await srv.queryChegou;
      await vi.advanceTimersByTimeAsync(QUERY_TIMEOUT_MS + 1);
      expect(await resultado).toBe('Query read timeout');
    } finally {
      srv.fechar();
      await pool.end().catch(() => undefined);
    }
  });

  // Pool cheio é ESPERA, não erro: o before-send segura conexão durante lock,
  // throttle e envio, e as leituras do turno contam com a fila (inbound-turn,
  // get-lead-context). `connectionTimeoutMillis` transformaria essa espera em
  // 'timeout exceeded when trying to connect' — por isso o pool não o usa.
  it('com o pool cheio, quem chega espera a vaga em vez de errar', async () => {
    vi.stubEnv('DB_POOL_MAX', '1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const srv = await servidorMudo();
    const pool = createPool(`postgres://teste@127.0.0.1:${srv.porta}/db`, () => undefined);
    try {
      const primeiro = await pool.connect();
      let desfecho = 'esperando';
      const segundo = pool.connect().then(
        (client) => {
          desfecho = 'conectou';
          return client;
        },
        (err: Error) => {
          desfecho = err.message;
          return undefined;
        },
      );
      await vi.advanceTimersByTimeAsync(2 * QUERY_TIMEOUT_MS);
      const antesDaVaga = desfecho;
      // libera ANTES de afirmar: com cliente em checkout, o pool.end() do finally
      // esperaria para sempre e o vermelho viraria timeout do vitest.
      primeiro.release();
      (await segundo)?.release();
      expect(antesDaVaga).toBe('esperando');
      expect(desfecho).toBe('conectou');
    } finally {
      srv.fechar();
      await pool.end().catch(() => undefined);
    }
  });
});

describe('TLS da conexão', () => {
  afterEach(() => vi.unstubAllEnvs());

  /** O que o `pg` de verdade resolveu, já com URL, ambiente e opção somados. */
  async function sslResolvido(url: string): Promise<unknown> {
    const pool = createPool(url, () => undefined);
    const Cliente = (pool as unknown as { Client: new (o: unknown) => { connectionParameters: { ssl: unknown } } }).Client;
    const { ssl } = new Cliente((pool as unknown as { options: unknown }).options).connectionParameters;
    await pool.end();
    return ssl;
  }

  it.each([
    'postgresql://postgres:s@db.projeto.supabase.co:5432/postgres',
    'postgresql://postgres.projeto:s@aws-0-sa-east-1.pooler.supabase.com:5432/postgres',
    'postgresql://postgres.projeto:s@AWS-0-sa-east-1.POOLER.SUPABASE.COM:6543/postgres?pgbouncer=true',
  ])('a nuvem do Supabase usa TLS: %s', async (url) => {
    vi.stubEnv('PGSSLMODE', '');
    expect(await sslResolvido(url)).toEqual({ rejectUnauthorized: false });
  });

  it.each([
    'postgresql://postgres:s@127.0.0.1:54322/postgres',
    'postgresql://postgres:s@db:5432/postgres',
    'postgresql://postgres:s@supabase-db:5432/postgres',
    'postgresql://postgres:s@banco.example.com:5432/postgres',
    'postgresql://postgres:s@supabase.co.example.com:5432/postgres',
  ])('banco próprio conecta do jeito que a URL diz: %s', async (url) => {
    vi.stubEnv('PGSSLMODE', '');
    expect(await sslResolvido(url)).toBe(false);
  });

  it('a escolha escrita na URL vale: verify-full confere o certificado, disable não usa TLS', async () => {
    vi.stubEnv('PGSSLMODE', '');
    const base = 'postgresql://postgres:s@db.projeto.supabase.co:5432/postgres';
    expect(await sslResolvido(`${base}?sslmode=verify-full`)).toEqual({});
    expect(await sslResolvido(`${base}?sslmode=disable`)).toBe(false);
  });

  it('a escolha escrita no ambiente vale, e URL que o Node não lê fica com o pg', () => {
    vi.stubEnv('PGSSLMODE', 'verify-full');
    expect(tlsDaNuvemDoSupabase('postgresql://postgres:s@db.projeto.supabase.co/postgres')).toBeUndefined();
    vi.stubEnv('PGSSLMODE', '');
    expect(tlsDaNuvemDoSupabase('/var/run/postgresql banco')).toBeUndefined();
  });
});
