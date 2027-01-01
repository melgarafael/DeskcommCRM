// @vitest-environment node
/**
 * INSTALAR UM MÓDULO NÃO DERRUBA AS LEITURAS EM ANDAMENTO (issue #7251).
 *
 * Toda provisionadora termina em `fn_proteger_modulo_provisionado()`, que chama
 * `fn_aplicar_travas_de_suporte()`. Ela refazia as policies `support_write_*` de TODA tabela de
 * organização, e `drop`/`create policy` pega ACCESS EXCLUSIVE — o único modo que conflita com
 * SELECT — até o commit. A leitura de permissões (`lib/auth/server.ts`) segura
 * `user_organizations` e pede `organizations`: em ordens opostas, 40P01.
 *
 * O que se mede:
 *   1. a ORDEM E O ALCANCE das travas: dentro da transação da instalação, `pg_locks` diz que
 *      tabelas que já existiam ficaram em ACCESS EXCLUSIVE. É determinístico, sem corrida;
 *   2. o CICLO, com duas sessões de verdade: a leitura segura `user_organizations`, a instalação
 *      roda, e a leitura segue para as tabelas que a instalação segura;
 *   3. que a função continua convergindo: conserta a trava que falta ou está errada;
 *   4. que a instalação segue inteira ou nada, e reinstalar não muda o núcleo.
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const pool = new Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
  max: 4,
});

const ATOR = "e7251000-0000-4000-8000-000000000001";

/**
 * A única tabela do núcleo que uma instalação ainda trava para leitura:
 * `fn_financeiro_ligar_caixa_a_comanda()` devolve a FK do caixa com `drop constraint` + `add`, no
 * ÚLTIMO comando do corpo. Uma tabela só, pedida por último, não fecha ciclo com leitura.
 */
const TRAVA_CONHECIDA: Record<string, string[]> = { financeiro: ["financial_entries"] };

async function emTransacao<T>(corpo: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    return await corpo(c);
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}

const instalar = (c: PoolClient, modulo: string) =>
  c.query("select public.fn_modulo_instalar($1, $2, $3)", [ATOR, randomUUID(), modulo]);

/** Tabelas que já existiam em `public`, por oid. */
async function tabelasDeAntes(): Promise<string[]> {
  const r = await pool.query(
    "select oid::text from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')",
  );
  return r.rows.map((l) => l.oid);
}

/** Das tabelas de antes, as que a sessão `pid` segura em ACCESS EXCLUSIVE. */
async function travadasParaLeitura(
  q: Pool | PoolClient,
  pid: number,
  antes: string[],
): Promise<string[]> {
  const r = await q.query(
    `select c.relname from pg_locks l join pg_class c on c.oid = l.relation
      where l.pid = $1 and l.granted and l.mode = 'AccessExclusiveLock' and c.oid = any($2::oid[])
      order by c.relname`,
    [pid, antes],
  );
  return r.rows.map((l) => l.relname);
}

const pidDe = async (c: PoolClient): Promise<number> =>
  (await c.query("select pg_backend_pid() as pid")).rows[0].pid;

const POLICIES = `
  select p.oid::text, c.relname, p.polname, p.polcmd, p.polpermissive, p.polroles::text,
         pg_get_expr(p.polqual, p.polrelid) as usando, pg_get_expr(p.polwithcheck, p.polrelid) as conferindo
    from pg_policy p join pg_class c on c.oid = p.polrelid
   where c.oid = any($1::oid[]) order by p.oid`;

beforeAll(async () => {
  await pool.query("insert into auth.users(id, email) values ($1, $2)", [
    ATOR,
    "instala-7251@invariant.test",
  ]);
  await pool.query(
    `insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
     values ($1, $1, 'full', false, 'Teste da issue 7251')`,
    [ATOR],
  );
});

afterAll(async () => {
  await pool.end();
});

describe("a instalação não trava o núcleo para leitura", () => {
  it("nenhum módulo do catálogo segura tabela que já existia em ACCESS EXCLUSIVE", async () => {
    const antes = await tabelasDeAntes();
    const modulos = (
      await pool.query(`
        select substring(proname from '^fn_(.+)_provisionar$') as modulo from pg_proc
         where pronamespace = 'public'::regnamespace and proname ~ '^fn_.+_provisionar$' order by 1`)
    ).rows.map((l) => l.modulo as string);
    expect(modulos).toEqual(expect.arrayContaining(["catalogo_servicos", "financeiro"]));

    const travadas: Record<string, string[]> = {};
    for (const modulo of modulos) {
      const lista = await emTransacao(async (c) => {
        await instalar(c, modulo);
        return travadasParaLeitura(c, await pidDe(c), antes);
      });
      const inesperadas = lista.filter((t) => !TRAVA_CONHECIDA[modulo]?.includes(t));
      if (inesperadas.length > 0) travadas[modulo] = inesperadas;
    }
    expect(travadas).toEqual({});
  });

  it("o medidor enxerga: uma policy refeita no núcleo aparece como ACCESS EXCLUSIVE", async () => {
    const antes = await tabelasDeAntes();
    const lista = await emTransacao(async (c) => {
      await c.query("create policy sonda_7251 on public.organizations for select using (true)");
      return travadasParaLeitura(c, await pidDe(c), antes);
    });
    expect(lista).toEqual(["organizations"]);
  });
});

describe("a leitura de permissões e a instalação ao mesmo tempo", () => {
  it.each(["catalogo_servicos", "financeiro"])(
    "%s: ninguém espera e ninguém cai com 40P01",
    async (modulo) => {
      const antes = await tabelasDeAntes();
      const leitura = await pool.connect();
      const instalacao = await pool.connect();
      const erros: string[] = [];
      const anotar = (e: { code?: string; message: string }) =>
        void erros.push(e.code ?? e.message);
      try {
        await leitura.query("begin");
        await leitura.query("select 1 from public.user_organizations limit 1");
        const pidLeitura = await pidDe(leitura);
        const pidInstalacao = await pidDe(instalacao);
        await instalacao.query("begin");

        let terminou = false;
        const instalando = instalar(instalacao, modulo)
          .then(() => undefined, anotar)
          .finally(() => (terminou = true));

        // Espera um dos dois desfechos: a instalação termina, ou para atrás da leitura.
        let esperando = false;
        const prazo = Date.now() + 20_000;
        while (!terminou && !esperando && Date.now() < prazo) {
          const r = await pool.query("select $1::int = any(pg_blocking_pids($2::int)) as preso", [
            pidLeitura,
            pidInstalacao,
          ]);
          esperando = r.rows[0].preso;
          if (!esperando) await new Promise((ok) => setTimeout(ok, 20));
        }

        // A leitura segue para uma tabela que a instalação já segura: é o que fecha o ciclo.
        const seguras = esperando ? await travadasParaLeitura(pool, pidInstalacao, antes) : [];
        await leitura
          .query(`select 1 from public.${seguras[0] ?? "organizations"} limit 1`)
          .catch(anotar);
        await leitura.query("rollback");
        await instalando;

        expect({ esperando, erros, seguras }).toEqual({ esperando: false, erros: [], seguras: [] });
        expect(terminou).toBe(true);
      } finally {
        await leitura.query("rollback").catch(() => undefined);
        await instalacao.query("rollback").catch(() => undefined);
        leitura.release();
        instalacao.release();
      }
    },
  );
});

describe("fn_aplicar_travas_de_suporte continua convergindo", () => {
  it("refaz a trava que falta e a que está errada, tira a sobra da tabela só do servidor, e só trava essas", async () => {
    const antes = await tabelasDeAntes();
    const alvos = ["contacts", "organizations", "user_organizations"];
    const servidor = (
      await pool.query(`
        select c.relname from pg_class c
         where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
           and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped)
           and not (has_table_privilege('authenticated', c.oid, 'insert')
                 or has_table_privilege('authenticated', c.oid, 'update')
                 or has_table_privilege('authenticated', c.oid, 'delete'))
         order by c.relname limit 1`)
    ).rows[0].relname as string;

    const c = await pool.connect();
    const travas = async () =>
      (
        await c.query(
          `select c.relname, p.polname, p.polcmd, p.polpermissive, p.polroles::text,
                  pg_get_expr(p.polqual, p.polrelid) as usando, pg_get_expr(p.polwithcheck, p.polrelid) as conferindo
             from pg_policy p join pg_class c on c.oid = p.polrelid
            where p.polname like 'support\\_write\\_%' and c.relnamespace = 'public'::regnamespace
            order by 1, 2`,
        )
      ).rows;
    try {
      const certo = await travas();
      expect(certo.length).toBeGreaterThan(0);
      // O estrago é confirmado antes, para as travas dele não se misturarem às da função.
      await c.query(`
        drop policy if exists support_write_delete on public.contacts;
        drop policy if exists support_write_update on public.organizations;
        create policy support_write_update on public.organizations as restrictive for update to authenticated
          using (public.fn_support_write_allowed(id)) with check (true);
        drop policy if exists support_write_insert on public.user_organizations;
        create policy support_write_insert on public.user_organizations for insert to authenticated
          with check (public.fn_support_write_allowed(organization_id));
        create policy support_write_insert on public.${servidor} as restrictive for insert to authenticated
          with check (public.fn_support_write_allowed(organization_id));`);
      expect(await travas()).not.toEqual(certo);

      await c.query("begin");
      await c.query("select public.fn_aplicar_travas_de_suporte()");
      const travadas = await travadasParaLeitura(c, await pidDe(c), antes);
      await c.query("commit");

      expect(await travas()).toEqual(certo);
      // `contacts` e `user_organizations` só entram se a sessão puder escrever nelas.
      expect(travadas).toContain("organizations");
      expect(travadas).toContain(servidor);
      expect(travadas.filter((t) => ![...alvos, servidor].includes(t))).toEqual([]);
    } finally {
      await c.query("rollback").catch(() => undefined);
      c.release();
    }
  });
});

describe("inteira ou nada, e o núcleo intocado", () => {
  it("falha depois de criar a tabela não deixa tabela, registro nem recibo", async () => {
    await pool.query(`
      create or replace function public.fn_sonda7251_provisionar() returns void
      language plpgsql security definer set search_path = public as $p$
      begin
        create table public.sonda_7251 (
          id uuid primary key default gen_random_uuid(),
          organization_id uuid not null references public.organizations(id) on delete cascade);
        perform public.fn_proteger_modulo_provisionado();
        raise exception 'falha no meio';
      end $p$;
      revoke execute on function public.fn_sonda7251_provisionar() from public, anon, authenticated;`);
    const op = randomUUID();
    try {
      await expect(
        pool.query("select public.fn_modulo_instalar($1, $2, 'sonda7251')", [ATOR, op]),
      ).rejects.toThrow("falha no meio");
      const r = await pool.query(
        `select to_regclass('public.sonda_7251') as tabela,
                (select count(*)::int from public.modulos_instalados where modulo = 'sonda7251') as registros,
                (select count(*)::int from public.extension_operations where id = $1) as recibos`,
        [op],
      );
      expect(r.rows[0]).toEqual({ tabela: null, registros: 0, recibos: 0 });
    } finally {
      await pool.query("drop function public.fn_sonda7251_provisionar()");
    }
  });

  it("instalar e reinstalar deixam as policies do núcleo iguais, e a tabela do módulo nasce com as três travas", async () => {
    const antes = await tabelasDeAntes();
    const nucleo = (await pool.query(POLICIES, [antes])).rows;
    await emTransacao(async (c) => {
      await instalar(c, "financeiro");
      const travas = () =>
        c.query(
          `select polname from pg_policy where polrelid = 'public.sales'::regclass and polname like 'support\\_write\\_%' order by 1`,
        );
      const esperado = ["support_write_delete", "support_write_insert", "support_write_update"];
      expect((await travas()).rows.map((l) => l.polname)).toEqual(esperado);
      await instalar(c, "financeiro");
      expect((await travas()).rows.map((l) => l.polname)).toEqual(esperado);
      expect((await c.query(POLICIES, [antes])).rows).toEqual(nucleo);
    });
  });
});
