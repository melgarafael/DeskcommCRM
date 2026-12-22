/**
 * A busca do arquivo de recados (desenho: C4) — o ÚNICO `fetch` do canal.
 *
 * Sob demanda: só quando quem administra abre o sistema, no máximo a cada 6 h,
 * e 1 h depois de uma falha. Uma busca por vez por processo. O pedido é fixo e
 * igual para todos: sem cookie, sem versão do produto, sem identificador.
 *
 * Quem chama decide ANTES se a busca pode sair (canal ativo, chaves, estreia);
 * aqui só se confere de novo o que é barato e não depende do banco.
 *
 * A memória mora em `globalThis` pelo mesmo motivo do memo da marca: a rota e o
 * layout podem carregar cópias diferentes deste módulo.
 */
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { gravarLinhasDaInstalacao } from "@/lib/instalacao/config";
import { logger } from "@/lib/logger";

import { verificarArquivo, type ArquivoAceito } from "./assinatura";
import { chavesEmVigor } from "./chaves";
import { CHAVE, chaveDoPiso, gravarUmaVez, iso, type EstadoDosRecados } from "./estado";

export const ORIGEM_DOS_RECADOS = "https://raw.githubusercontent.com/melgarafael/recados/main/v1/publicado.json";

export const LIMITE_DO_CORPO_BYTES = 512 * 1024;
const TEMPO_MAXIMO_MS = 5_000;
const VALIDADE_DO_CACHE_MS = 6 * 60 * 60 * 1000;
const ESPERA_DEPOIS_DE_FALHA_MS = 60 * 60 * 1000;

export type SituacaoDaBusca =
  | "ok"
  | "indisponivel"
  | "ilegivel"
  | "replay"
  | "atualize"
  | "recusado"
  | "erro_interno";

interface MemoriaDosRecados {
  arquivo: ArquivoAceito | null;
  /** A última confirmação válida (o `replay` não renova). */
  confirmadoEm: number | null;
  ultimaTentativa: { readonly situacao: SituacaoDaBusca; readonly em: number } | null;
  emVoo: Promise<void> | null;
}

declare global {
  var __recadosEmMemoria: MemoriaDosRecados | undefined;
}

function memoria(): MemoriaDosRecados {
  globalThis.__recadosEmMemoria ??= { arquivo: null, confirmadoEm: null, ultimaTentativa: null, emVoo: null };
  return globalThis.__recadosEmMemoria;
}

export interface RecadosEmMemoria {
  readonly arquivo: ArquivoAceito | null;
  readonly confirmadoEm: number | null;
  readonly ultimaTentativa: { readonly situacao: SituacaoDaBusca; readonly em: number } | null;
}

export function recadosEmMemoria(): RecadosEmMemoria {
  const { arquivo, confirmadoEm, ultimaTentativa } = memoria();
  return { arquivo, confirmadoEm, ultimaTentativa };
}

/** Canal desligado: o que já chegou some, e a próxima busca começa do zero. */
export function esquecerRecados(): void {
  globalThis.__recadosEmMemoria = { arquivo: null, confirmadoEm: null, ultimaTentativa: null, emVoo: null };
}

/**
 * Busca se o cache venceu, e espera a busca (no máximo o tempo do `fetch`, 5 s).
 * Busca em voo é compartilhada: duas telas abertas juntas fazem UM pedido.
 */
export function atualizarRecados(estado: EstadoDosRecados, agora: number): Promise<void> {
  const m = memoria();
  if (chavesEmVigor().length === 0) return Promise.resolve();
  if (m.confirmadoEm !== null && agora - m.confirmadoEm < VALIDADE_DO_CACHE_MS) return Promise.resolve();
  if (m.ultimaTentativa && m.ultimaTentativa.situacao !== "ok" && agora - m.ultimaTentativa.em < ESPERA_DEPOIS_DE_FALHA_MS) {
    return Promise.resolve();
  }
  m.emVoo ??= buscarEVerificar(estado, agora).finally(() => {
    memoria().emVoo = null;
  });
  return m.emVoo;
}

/** O pedido inteiro, num lugar só — a forma dele é cercada por teste. */
export function pedidoDosRecados(): { readonly url: string; readonly init: RequestInit } {
  return {
    url: env.RECADOS_ORIGEM.trim() || ORIGEM_DOS_RECADOS,
    init: {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TEMPO_MAXIMO_MS),
      headers: { accept: "application/json" },
    },
  };
}

/** Passo 1 da regra de aceitação: status 200, até 512 KB lidos em fluxo, JSON válido. */
async function baixar(): Promise<unknown> {
  const { url, init } = pedidoDosRecados();
  const resposta = await fetch(url, init);
  if (resposta.status !== 200 || !resposta.body) throw new Error(`status ${resposta.status}`);
  const leitor = resposta.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > LIMITE_DO_CORPO_BYTES) {
      await leitor.cancel();
      throw new Error("corpo acima de 512 KB");
    }
    partes.push(value);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(partes))) as unknown;
}

async function buscarEVerificar(estado: EstadoDosRecados, agora: number): Promise<void> {
  // "Já buscou?" é fato gravado quando o PRIMEIRO pedido sai, dê certo ou não.
  if (estado.primeiraBuscaEm === null) await gravarUmaVez(CHAVE.PRIMEIRA_BUSCA_EM, agora);

  let corpo: unknown;
  try {
    corpo = await baixar();
  } catch (erro) {
    return falhou("indisponivel", agora, erro instanceof Error ? erro.message : String(erro));
  }

  const resultado = verificarArquivo(corpo, {
    chaves: chavesEmVigor(),
    revogadas: estado.revogadas,
    pisos: estado.pisos,
    agora,
  });
  if (resultado.situacao !== "aceito") return falhou(resultado.situacao, agora);

  // Revogações e pisos numa gravação só, ANTES de o arquivo valer. Sem ela, nada muda.
  const linhas: Record<string, string> = {};
  if (resultado.novasRevogadas.length > 0) {
    linhas[CHAVE.CHAVES_REVOGADAS] = [...estado.revogadas, ...resultado.novasRevogadas].join(",");
  }
  for (const [id, piso] of resultado.pisos) linhas[chaveDoPiso(id)] = iso(piso);
  if (!(await gravarLinhasDaInstalacao(linhas, null))) return falhou("erro_interno", agora);

  const m = memoria();
  m.arquivo = resultado.arquivo;
  m.confirmadoEm = agora;
  m.ultimaTentativa = { situacao: "ok", em: agora };

  if (resultado.conteudoNovo) {
    await audit({
      action: "recados.recebidos",
      resourceType: "recados",
      metadata: {
        emitido_em: resultado.arquivo.emitidoEm,
        recados: resultado.arquivo.recados.length,
        descartados: resultado.arquivo.descartados,
        revogadas: resultado.novasRevogadas,
      },
    });
  }
}

async function falhou(situacao: SituacaoDaBusca, agora: number, detalhe?: string): Promise<void> {
  const m = memoria();
  const anterior = m.ultimaTentativa?.situacao;
  // O conteúdo confirmado e a hora da confirmação ficam: a regra das 72 h é quem os tira.
  m.ultimaTentativa = { situacao, em: agora };
  logger.warn("recados: busca sem confirmação", { situacao, ...(detalhe ? { detalhe } : {}) });
  if (situacao === "recusado" && anterior !== "recusado") {
    await audit({ action: "recados.recusados", resourceType: "recados", metadata: { situacao } });
  }
}
