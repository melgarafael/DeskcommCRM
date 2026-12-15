/**
 * O CACHE E A VEZ DAS CONSULTAS DO PAINEL COMERCIAL.
 *
 * ═══ O problema (medido em produção) ═══
 *
 * O painel lê pelo pool do PROCESSO (`portaDaAplicacao()` → `getRequestPool()`,
 * `max` 10, sem `connectionTimeoutMillis` de propósito), o mesmo do CRM
 * inteiro. Quem troca de aba antes de a anterior terminar faz o navegador
 * abortar, mas o servidor segue com as consultas da aba abandonada (componente
 * de servidor não recebe sinal de cancelamento). Cada aba nova entrava na
 * fila atrás das abandonadas: 14 s, 35 s, 63 s, até "algo deu errado" — e o
 * chat do site e os agentes esperavam na mesma fila.
 *
 * ═══ O que este arquivo faz ═══
 *
 *  1. `lembrar`: guarda o RESULTADO de cada leitura por organização + o que
 *     muda a resposta, por `TTL_DO_CACHE_MS`. Pedido igual em voo espera a
 *     MESMA promessa (a aba abandonada não é desperdício: quem volta a ela
 *     pega o que ela leu). Erro não fica guardado. A chave SEMPRE começa pelo
 *     id da organização.
 *  2. `dbDoPainel`: embrulha a porta do banco para que no máximo
 *     `LIMITE_DE_CONSULTAS` consultas do painel rodem ao mesmo tempo no
 *     processo. O resto espera a vez AQUI, fora do pool: o painel nunca ocupa
 *     mais que esse tanto das conexões do CRM.
 *  3. `invalidarCacheDoPainel`: quem grava a configuração ou age na roleta
 *     zera o que é daquela organização.
 *
 * ═══ Por que `globalThis` ═══
 *
 * Mesmo motivo medido em `lib/branding/instalacao.ts`: a rota que GRAVA
 * (`app/api/v1/painel-comercial/*`) e a página que RENDERIZA carregam runtimes
 * diferentes do bundler, cada um com a sua cópia deste módulo. Um `Map` de
 * arquivo faria a invalidação zerar um cache que a página nunca lê, e dois
 * semáforos dobrariam o teto. Em `globalThis` as duas cópias enxergam o mesmo.
 * `unstable_cache` segue com zero uso no repositório (a mesma decisão de lá).
 *
 * O que isto NÃO resolve, declarado: mais de um processo de app (cada um com
 * o seu cache e o seu teto) e escrita que não passa pelas funções do painel
 * (lead movido no CRM, ligação nova): essas aparecem quando o TTL vence.
 */
import type { Db, Parametros } from "@/lib/db";

/** Quanto tempo um resultado lido vale. Os números podem atrasar até isto. */
export const TTL_DO_CACHE_MS = 3 * 60_000;

/**
 * Teto de resultados guardados no processo, para a memória não crescer sem
 * limite. Passou do teto, sai o usado há mais tempo. A parte grande (todos os
 * leads da organização, alguns MB numa organização grande) tem UMA entrada por
 * organização, sem datas na chave (`baseDoPainel`); as entradas por período
 * são só o que cai na janela.
 */
export const MAX_ENTRADAS_NO_CACHE = 30;

/** Quantas consultas do painel podem rodar ao mesmo tempo no processo (pool tem 10). */
export const LIMITE_DE_CONSULTAS = 3;

// ─── O semáforo ─────────────────────────────────────────────────────────────

export interface Semaforo {
  /** Roda `fn` quando houver vaga; a vaga volta com sucesso ou erro. */
  executar<T>(fn: () => Promise<T>): Promise<T>;
  /** Quantas estão rodando agora. */
  emUso(): number;
  /** Quantas esperam a vez. */
  naFila(): number;
}

/** Semáforo simples, por ordem de chegada. */
export function criarSemaforo(limite: number): Semaforo {
  let ocupadas = 0;
  const fila: (() => void)[] = [];
  const liberar = () => {
    const proxima = fila.shift();
    // A vaga passa direto para quem espera: `ocupadas` não desce nem sobe.
    if (proxima) proxima();
    else ocupadas--;
  };
  return {
    async executar<T>(fn: () => Promise<T>): Promise<T> {
      if (ocupadas < limite) ocupadas++;
      else await new Promise<void>((resolve) => fila.push(resolve));
      try {
        return await fn();
      } finally {
        liberar();
      }
    },
    emUso: () => ocupadas,
    naFila: () => fila.length,
  };
}

// ─── O estado do processo ───────────────────────────────────────────────────

interface Entrada {
  organizationId: string;
  promessa: Promise<unknown>;
  /** `null` enquanto a leitura está em voo (em voo não vence: é o dedupe). */
  lidoEm: number | null;
}

interface EstadoDoCache {
  entradas: Map<string, Entrada>;
  semaforo: Semaforo;
}

declare global {
  var __cacheDoPainelComercial: EstadoDoCache | undefined;
}

function estado(): EstadoDoCache {
  globalThis.__cacheDoPainelComercial ??= {
    entradas: new Map(),
    semaforo: criarSemaforo(LIMITE_DE_CONSULTAS),
  };
  return globalThis.__cacheDoPainelComercial;
}

/** Para os testes: começa do zero (cache vazio, semáforo novo). */
export function zerarCacheDoPainel(): void {
  globalThis.__cacheDoPainelComercial = undefined;
}

/** O semáforo do processo (exportado para os testes e para diagnóstico). */
export function semaforoDoPainel(): Semaforo {
  return estado().semaforo;
}

// ─── O cache ────────────────────────────────────────────────────────────────

function vencida(e: Entrada, agora: number): boolean {
  return e.lidoEm !== null && agora - e.lidoEm >= TTL_DO_CACHE_MS;
}

/**
 * O resultado de `ler` para esta organização e estas `partes`, lido no máximo
 * uma vez por `TTL_DO_CACHE_MS`. `partes` precisa ter TUDO que muda a resposta
 * (janela, campanhas, fuso, modo público…); a organização já entra sozinha.
 * Quem recebe o valor não deve alterá-lo: ele é compartilhado.
 */
export function lembrar<T>(organizationId: string, partes: readonly unknown[], ler: () => Promise<T>): Promise<T> {
  const { entradas } = estado();
  const agora = Date.now();
  for (const [k, e] of entradas) if (vencida(e, agora)) entradas.delete(k);

  const chave = JSON.stringify([organizationId, ...partes]);
  const existente = entradas.get(chave);
  if (existente) {
    // Usada agora: vai para o fim da fila de saída.
    entradas.delete(chave);
    entradas.set(chave, existente);
    return existente.promessa as Promise<T>;
  }

  const entrada: Entrada = { organizationId, promessa: Promise.resolve(), lidoEm: null };
  const promessa = ler().then(
    (valor) => {
      // Invalidada ou despejada enquanto lia: entrega a quem esperava, não reinstala.
      if (entradas.get(chave) === entrada) entrada.lidoEm = Date.now();
      return valor;
    },
    (erro: unknown) => {
      if (entradas.get(chave) === entrada) entradas.delete(chave);
      throw erro;
    },
  );
  entrada.promessa = promessa;
  entradas.set(chave, entrada);
  while (entradas.size > MAX_ENTRADAS_NO_CACHE) {
    const maisAntiga = entradas.keys().next().value;
    if (maisAntiga === undefined) break;
    entradas.delete(maisAntiga);
  }
  return promessa;
}

/** Zera o que é desta organização. Chamada por quem grava configuração ou age na roleta. */
export function invalidarCacheDoPainel(organizationId: string): void {
  const { entradas } = estado();
  for (const [k, e] of entradas) if (e.organizationId === organizationId) entradas.delete(k);
}

// ─── A porta com vez ────────────────────────────────────────────────────────

/**
 * A marca da porta já embrulhada. `Symbol.for` (registro global), e não
 * `instanceof`: o bundler pode carregar duas cópias deste módulo (ver o
 * cabeçalho), cada uma com a sua classe, e o semáforo é um só. Uma cópia
 * embrulhando a porta da outra faria a consulta segurar uma vaga e esperar
 * outra no mesmo semáforo — com o teto cheio assim, tudo para.
 */
const MARCA_DA_PORTA_COM_VEZ = Symbol.for("deskcomm.painel-comercial.porta-com-vez");

class PortaComVez implements Db {
  readonly [MARCA_DA_PORTA_COM_VEZ] = true;

  constructor(readonly original: Db) {}

  query<T>(sql: string, parametros?: Parametros): Promise<T[]> {
    return semaforoDoPainel().executar(() => this.original.query<T>(sql, parametros));
  }

  queryOne<T>(sql: string, parametros?: Parametros): Promise<T | null> {
    return semaforoDoPainel().executar(() => this.original.queryOne<T>(sql, parametros));
  }
}

/**
 * A porta do banco para as leituras do painel: cada consulta espera vaga no
 * semáforo do processo. Embrulhar de novo devolve a mesma porta — uma
 * consulta nunca pega duas vagas (o que travaria tudo com o teto cheio).
 */
export function dbDoPainel(db: Db): Db {
  return (db as Partial<Record<typeof MARCA_DA_PORTA_COM_VEZ, unknown>>)[MARCA_DA_PORTA_COM_VEZ] === true ? db : new PortaComVez(db);
}
