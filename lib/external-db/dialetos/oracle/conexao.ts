/**
 * Pool, consulta SOMENTE LEITURA e teste de conexão do Oracle.
 *
 * Usa o modo thin do `oracledb`: JavaScript puro, sem Oracle Instant Client e sem
 * biblioteca cliente no sistema. Um pool por conexão cadastrada, memoizado por
 * processo e chaveado pela versão do cadastro (editar a credencial derruba o pool
 * antigo), com teto de pools — o mesmo molde de `dialetos/mysql/conexao.ts` e de
 * `lib/external-db/conexao.ts`.
 *
 * Toda consulta roda depois de `SET TRANSACTION READ ONLY` no mesmo empréstimo de
 * conexão, com binds por posição (`:1`, `:2`...). A transação somente leitura é
 * encerrada com `COMMIT` (ou `ROLLBACK` em erro) antes de devolver a conexão ao
 * pool.
 *
 * `database_name` da conexão é o SERVICE NAME do Oracle; o descritor é
 * `host:port/service_name` (porta padrão 1521, ver `schemas.ts`), com `tcps://`
 * na frente sempre que o TLS não foi desligado.
 */
import oracledb from "oracledb";

import { logger } from "@/lib/logger";

import { interpretarPrivilegiosOracle, AVISO_SEM_CONFERIR } from "./grants";
import type { ResultadoDeTeste } from "../../conexao";
import { MENSAGEM_SERVICE_NAME_ORACLE, SERVICE_NAME_ORACLE } from "../../schemas";
import type { ConexaoExterna } from "../../types";

const MAX_POOLS = 32;
const MAX_CONEXOES_POR_POOL = 2;
const POOL_TIMEOUT_S = 30;
/** Teto para abrir a conexão de rede (segundos, unidade do driver). */
const CONNECT_TIMEOUT_S = 5;
/** Teto de cada ida ao banco numa conexão emprestada — o mesmo número do MySQL. */
export const CALL_TIMEOUT_MS = 10_000;

/** O mínimo que o código usa de uma conexão emprestada — e que os testes simulam. */
export interface ConexaoOracle {
  execute(
    sql: string,
    binds?: unknown[],
    options?: Record<string, unknown>,
  ): Promise<{ rows?: unknown[]; metaData?: Array<{ name: string }> }>;
  close(): Promise<void>;
  callTimeout?: number;
}

export interface PoolOracle {
  getConnection(): Promise<ConexaoOracle>;
  close(drainTime?: number): Promise<void>;
}

export interface ConfigOracle {
  user: string;
  password: string;
  connectString: string;
  connectTimeout: number;
  poolMin: number;
  poolMax: number;
  poolTimeout: number;
}

export interface CredenciaisOracle {
  user: string;
  password: string;
  connectString: string;
  connectTimeout: number;
}

/** Cadastro com service name fora do que `SERVICE_NAME_ORACLE` aceita. */
export class ServiceNameOracleInvalido extends Error {
  constructor() {
    super(MENSAGEM_SERVICE_NAME_ORACLE);
    this.name = "ServiceNameOracleInvalido";
  }
}

/**
 * `host:port/service_name`: `database_name` é o service name no Oracle. É o
 * ponto único por onde passam pool e teste, então a validação mora aqui também
 * (um cadastro antigo ou gravado por fora da API não escapa).
 *
 * TLS: `disable` fala TCP puro; qualquer outro modo vira `tcps://`. O modo thin
 * do driver confere sempre certificado e nome do servidor em TCPS, então
 * `prefer`/`require`/`verify-ca`/`verify-full` dão o mesmo resultado: TLS
 * verificado, sem cair para texto puro.
 */
export function stringDeConexaoOracle(c: ConexaoExterna): string {
  if (!SERVICE_NAME_ORACLE.test(c.database)) throw new ServiceNameOracleInvalido();
  const host = c.host.includes(":") && !c.host.startsWith("[") ? `[${c.host}]` : c.host;
  const endereco = `${host}:${c.port}/${c.database}`;
  return c.sslMode === "disable" ? endereco : `tcps://${endereco}`;
}

/** Credenciais para um cliente descartável (teste de conexão). */
export function credenciaisOracle(c: ConexaoExterna): CredenciaisOracle {
  return {
    user: c.username,
    password: c.password,
    connectString: stringDeConexaoOracle(c),
    connectTimeout: CONNECT_TIMEOUT_S,
  };
}

/** Opções do pool thin. Pura: é o que os testes conferem. */
export function configOracle(c: ConexaoExterna): ConfigOracle {
  return {
    ...credenciaisOracle(c),
    poolMin: 0,
    poolMax: MAX_CONEXOES_POR_POOL,
    poolTimeout: POOL_TIMEOUT_S,
  };
}

type Entrada = { chave: string; pool: Promise<PoolOracle> };
const pools = new Map<string, Entrada>();

function chaveDaConexao(c: ConexaoExterna): string {
  return [c.id, c.versao, c.dbType, c.host, c.port, c.database, c.username, c.sslMode].join("\u0000");
}

function evictarSeNecessario(): void {
  while (pools.size > MAX_POOLS) {
    const primeira = pools.keys().next().value as string | undefined;
    if (primeira === undefined) return;
    const entrada = pools.get(primeira);
    pools.delete(primeira);
    if (entrada) void entrada.pool.then((p) => p.close()).catch(() => undefined);
  }
}

/** Pool da conexão, criando/invalidando conforme o cadastro atual. */
export function obterPoolOracle(c: ConexaoExterna): Promise<PoolOracle> {
  const chave = chaveDaConexao(c);
  const existente = pools.get(c.id);
  if (existente && existente.chave === chave) {
    pools.delete(c.id);
    pools.set(c.id, existente); // toque de LRU
    return existente.pool;
  }
  if (existente) {
    pools.delete(c.id);
    void existente.pool.then((p) => p.close()).catch(() => undefined);
  }
  const entrada: Entrada = {
    chave,
    pool: Promise.resolve()
      .then(() => oracledb.createPool(configOracle(c)) as unknown as Promise<PoolOracle>)
      .catch((err: unknown) => {
        // Não deixa um pool que falhou preso no cache: o próximo teste tenta de novo.
        if (pools.get(c.id) === entrada) pools.delete(c.id);
        throw err;
      }),
  };
  pools.set(c.id, entrada);
  // A rejeição é entregue a quem chamou; aqui só evitamos "unhandled" quando ninguém aguardou.
  void entrada.pool.catch(() => undefined);
  evictarSeNecessario();
  return entrada.pool;
}

export async function fecharPoolOracle(connectionId: string): Promise<void> {
  const entrada = pools.get(connectionId);
  if (!entrada) return;
  pools.delete(connectionId);
  await entrada.pool
    .then((p) => p.close())
    .catch(() => undefined);
}

export async function fecharTodosOsPoolsOracle(): Promise<void> {
  const entradas = [...pools.values()];
  pools.clear();
  await Promise.all(
    entradas.map((e) =>
      e.pool
        .then((p) => p.close())
        .catch(() => undefined),
    ),
  );
}

export interface ResultadoOracle<T> {
  rows: T[];
  fields: Array<{ name: string }>;
}

/**
 * Roda um SELECT dentro de `SET TRANSACTION READ ONLY`, com.bind por posição.
 * O `SET TRANSACTION READ ONLY` é SEMPRE o primeiro comando do empréstimo.
 */
export async function consultarOracle<T = Record<string, unknown>>(
  pool: PoolOracle,
  sql: string,
  values: unknown[] = [],
): Promise<ResultadoOracle<T>> {
  const conexao = await pool.getConnection();
  try {
    conexao.callTimeout = CALL_TIMEOUT_MS;
    await conexao.execute("SET TRANSACTION READ ONLY");
    const resultado = await conexao.execute(
      sql,
      values.map((v) => (v === undefined ? null : v)),
      { outFormat: oracledb.OUT_FORMAT_OBJECT },
    );
    await conexao.execute("COMMIT");
    return { rows: (resultado.rows ?? []) as T[], fields: resultado.metaData ?? [] };
  } catch (err) {
    await conexao.execute("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    await conexao.close().catch(() => undefined);
  }
}

function mensagemSegura(err: unknown): string {
  if (err instanceof Error) {
    // Primeira linha, truncada: o erro do driver pode citar host/porta, nunca a senha.
    return (err.message.split("\n", 1)[0] ?? "erro desconhecido").slice(0, 300);
  }
  return "erro desconhecido";
}

/**
 * Testa a conexão com um cliente descartável (sem poluir o cache de pools) e lê
 * os privilégios do usuário (`USER_TAB_PRIVS`, `USER_SYS_PRIVS`, `SESSION_PRIVS`)
 * para o aviso amarelo de escrita. Falhar ao ler os privilégios NÃO derruba o
 * teste: a conexão funciona, só não deu para conferir o usuário.
 */
export async function testarConexaoOracle(c: ConexaoExterna): Promise<ResultadoDeTeste> {
  let cliente: ConexaoOracle | null = null;
  try {
    cliente = (await oracledb.getConnection(credenciaisOracle(c))) as unknown as ConexaoOracle;
    cliente.callTimeout = CALL_TIMEOUT_MS;
    await cliente.execute("SELECT 1 FROM DUAL");
    let aviso: string | null;
    try {
      const conexao = cliente;
      const ler = async (sql: string): Promise<Array<Record<string, unknown>>> => {
        const resultado = await conexao.execute(sql, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });
        return (resultado.rows ?? []) as Array<Record<string, unknown>>;
      };
      const tabela = await ler(
        'SELECT privilege AS "privilegio", owner AS "dono", table_name AS "tabela", grantable AS "grantable" ' +
          "FROM user_tab_privs",
      );
      const sistema = await ler(
        'SELECT privilege AS "privilegio", admin_option AS "administrador" FROM user_sys_privs',
      );
      const sessao = await ler('SELECT privilege AS "privilegio" FROM session_privs');
      aviso = interpretarPrivilegiosOracle({
        tabela: tabela.map((l) => ({
          privilegio: String(l.privilegio ?? ""),
          dono: l.dono == null ? null : String(l.dono),
          tabela: l.tabela == null ? null : String(l.tabela),
          grantable: String(l.grantable ?? "NO").toUpperCase() === "YES",
        })),
        sistema: sistema.map((l) => ({
          privilegio: String(l.privilegio ?? ""),
          administrador: String(l.administrador ?? "NO").toUpperCase() === "YES",
        })),
        sessao: sessao.map((l) => String(l.privilegio ?? "")),
      });
    } catch (err) {
      logger.warn("[external-db.oracle] leitura de privilégios falhou", {
        connectionId: c.id,
        erro: mensagemSegura(err),
      });
      aviso = AVISO_SEM_CONFERIR;
    }
    return aviso === null ? { ok: true } : { ok: true, aviso };
  } catch (err) {
    return { ok: false, erro: mensagemSegura(err) };
  } finally {
    await cliente?.close().catch(() => undefined);
  }
}
