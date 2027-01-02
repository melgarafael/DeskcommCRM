/**
 * REGISTRO DE DRIVERS: o único lugar que sabe qual motor fala com qual banco.
 *
 * Quem abre, testa ou fecha uma conexão de banco externo passa por aqui e nunca
 * importa o driver de um motor (`pg`, `mysql2`, `oracledb`) diretamente. A conexão
 * traz o seu motor (`dbType`); o registro escolhe o driver. Trocar ou acrescentar
 * um motor é acrescentar UMA entrada em `DRIVERS` — nenhum chamador muda.
 *
 * PostgreSQL, MySQL e Oracle estão instalados. Pedir um motor sem driver falha
 * ALTO (`DriverIndisponivelError`): cair no PostgreSQL por engano leria o banco
 * errado com o protocolo errado e esconderia o defeito.
 */
import { fecharPool as fecharPoolPostgres, fecharTodosOsPools as fecharTodosPostgres, obterPool, testarConexao as testarPostgres } from "./conexao";
import type { ResultadoDeTeste } from "./conexao";
import { criarDialetoPostgres, type Dialeto } from "./dialeto";
import { criarDialetoMysql } from "./dialetos/mysql/dialeto";
import { fecharPoolMysql, fecharTodosOsPoolsMysql, testarConexaoMysql } from "./dialetos/mysql/conexao";
import { criarDialetoOracle } from "./dialetos/oracle/dialeto";
import { fecharPoolOracle, fecharTodosOsPoolsOracle, testarConexaoOracle } from "./dialetos/oracle/conexao";
import { criarDialetoDaLoja, testarLoja } from "./dialetos/woocommerce/dialeto";
import type { ConexaoExterna, TipoBanco } from "./types";

export type { ResultadoDeTeste };

export interface DriverDeBanco {
  /** O dialeto de leitura da conexão, já com a regra de fontes liberadas aplicada. */
  abrirDialeto(conexao: ConexaoExterna): Dialeto;
  /** Testa a conexão com um cliente descartável (não polui o cache de pools). */
  testar(conexao: ConexaoExterna): Promise<ResultadoDeTeste>;
  /** Derruba o pool da conexão, se houver (editar credencial, desativar, apagar). */
  fecharPool(connectionId: string): Promise<void>;
  /** Encerra todos os pools do motor (testes e desligamento do processo). */
  fecharTodosOsPools(): Promise<void>;
}

export class DriverIndisponivelError extends Error {
  constructor(tipo: TipoBanco) {
    super(`driver do motor "${tipo}" não está instalado`);
    this.name = "DriverIndisponivelError";
  }
}

const postgres: DriverDeBanco = {
  abrirDialeto: (conexao) =>
    criarDialetoPostgres(obterPool(conexao), { modo: conexao.sourceMode, fontes: conexao.fontes }),
  testar: (conexao) => testarPostgres(conexao),
  fecharPool: (connectionId) => fecharPoolPostgres(connectionId),
  fecharTodosOsPools: () => fecharTodosPostgres(),
};

const mysql: DriverDeBanco = {
  abrirDialeto: (conexao) => criarDialetoMysql(conexao, { modo: conexao.sourceMode, fontes: conexao.fontes }),
  testar: (conexao) => testarConexaoMysql(conexao),
  fecharPool: (connectionId) => fecharPoolMysql(connectionId),
  fecharTodosOsPools: () => fecharTodosOsPoolsMysql(),
};

const oracle: DriverDeBanco = {
  abrirDialeto: (conexao) => criarDialetoOracle(conexao, { modo: conexao.sourceMode, fontes: conexao.fontes }),
  testar: (conexao) => testarConexaoOracle(conexao),
  fecharPool: (connectionId) => fecharPoolOracle(connectionId),
  fecharTodosOsPools: () => fecharTodosOsPoolsOracle(),
};

/** A loja pela chave da API: cada leitura é um pedido HTTPS, não há pool. */
const woocommerceApi: DriverDeBanco = {
  abrirDialeto: (conexao) => criarDialetoDaLoja(conexao),
  testar: (conexao) => testarLoja(conexao),
  fecharPool: async () => undefined,
  fecharTodosOsPools: async () => undefined,
};

/** Os drivers instalados. */
const DRIVERS: Partial<Record<TipoBanco, DriverDeBanco>> = {
  postgres,
  mysql,
  oracle,
  woocommerce_api: woocommerceApi,
};

function instalados(): DriverDeBanco[] {
  return Object.values(DRIVERS).filter((d): d is DriverDeBanco => d !== undefined);
}

export function driverDe(tipo: TipoBanco): DriverDeBanco {
  const driver = DRIVERS[tipo];
  if (!driver) throw new DriverIndisponivelError(tipo);
  return driver;
}

export function abrirDialeto(conexao: ConexaoExterna): Dialeto {
  return driverDe(conexao.dbType).abrirDialeto(conexao);
}

export function testarConexao(conexao: ConexaoExterna): Promise<ResultadoDeTeste> {
  return driverDe(conexao.dbType).testar(conexao);
}

/** Fecha o pool dessa conexão em TODOS os drivers: quem chama só tem o id, não sabe o motor. */
export async function fecharPool(connectionId: string): Promise<void> {
  await Promise.all(instalados().map((d) => d.fecharPool(connectionId)));
}

export async function fecharTodosOsPools(): Promise<void> {
  await Promise.all(instalados().map((d) => d.fecharTodosOsPools()));
}
