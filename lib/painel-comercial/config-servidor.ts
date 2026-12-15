/**
 * Leitura e gravação da configuração do painel comercial no banco.
 *
 * A gravação é ATÔMICA e só na chave do painel: dentro de uma transação, a
 * linha da organização é travada (`for update`), a configuração atual é lida,
 * a mudança é aplicada e o `update` usa `jsonb_set` sobre o `settings` que está
 * NO BANCO — nunca sobre uma cópia lida antes. Assim um salvamento de outra
 * tela não perde a chave do painel, e este não apaga as outras. `enabled` (a
 * capacidade) é preservado: a tela de configuração nunca o grava.
 *
 * O pool é do servidor (sem RLS): quem chama já conferiu papel e organização
 * pela sessão, e o `where id = $1` é a organização da sessão.
 */
import type pg from "pg";

import type { Db } from "@/lib/db";

import { invalidarCacheDoPainel } from "./cache";
import { CHAVE_DO_PAINEL, configDoSettings, type ConfigDoPainel } from "./config";

export async function lerConfigDoPainel(db: Db, organizationId: string): Promise<ConfigDoPainel> {
  const linha = await db.queryOne<{ settings: unknown }>(
    `select settings from public.organizations where id = $1 limit 1`,
    [organizationId],
  );
  return configDoSettings(linha?.settings);
}

/**
 * Uma transação no pool do servidor. Mesmo padrão de
 * `lib/agent-engine/agent/playbook-seed.ts`: o cliente que falhou volta ao
 * pool com o erro, para não ser reemprestado com o `begin` de pé.
 */
export async function emTransacao<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let erroNaTransacao: Error | undefined;
  try {
    await client.query("begin");
    const resultado = await fn(client);
    await client.query("commit");
    return resultado;
  } catch (err) {
    erroNaTransacao = err instanceof Error ? err : new Error(String(err));
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release(erroNaTransacao);
  }
}

/** Lê a configuração DENTRO da transação, com a linha da organização travada. */
export async function configTravada(client: pg.PoolClient, organizationId: string): Promise<ConfigDoPainel | null> {
  const { rows } = await client.query<{ settings: unknown }>(
    `select settings from public.organizations where id = $1 for update`,
    [organizationId],
  );
  return rows[0] ? configDoSettings(rows[0].settings) : null;
}

/** Grava a configuração dentro da transação: só a chave do painel, preservando `enabled`. */
export async function gravarConfigTravada(
  client: pg.PoolClient,
  organizationId: string,
  config: ConfigDoPainel,
): Promise<void> {
  await client.query(
    `update public.organizations
        set settings = jsonb_set(
              coalesce(settings, '{}'::jsonb),
              array[$2::text],
              coalesce(settings->$2, '{}'::jsonb) || $3::jsonb,
              true)
      where id = $1`,
    [organizationId, CHAVE_DO_PAINEL, JSON.stringify(config)],
  );
}

/**
 * Lê, muda e grava numa transação só. `mudar` devolve a configuração nova ou
 * lança (a transação volta atrás). Devolve a configuração gravada.
 */
export async function mudarConfigDoPainel(
  pool: pg.Pool,
  organizationId: string,
  mudar: (atual: ConfigDoPainel) => ConfigDoPainel | Promise<ConfigDoPainel>,
): Promise<ConfigDoPainel> {
  const gravado = await emTransacao(pool, async (client) => {
    const atual = await configTravada(client, organizationId);
    if (!atual) throw new Error("organização não encontrada");
    const nova = await mudar(atual);
    await gravarConfigTravada(client, organizationId, nova);
    return nova;
  });
  // Depois do commit: o painel não pode seguir mostrando o que valia antes.
  invalidarCacheDoPainel(organizationId);
  return gravado;
}

export interface FunilDaOrganizacao {
  id: string;
  nome: string;
}

export async function funisDaOrganizacao(db: Db, organizationId: string): Promise<FunilDaOrganizacao[]> {
  return db.query<FunilDaOrganizacao>(
    `select id::text as id, name as nome
       from public.crm_pipelines
      where organization_id = $1 and not is_archived
      order by position, name`,
    [organizationId],
  );
}
