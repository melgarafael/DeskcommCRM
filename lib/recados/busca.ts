/**
 * A busca do arquivo de recados (desenho: C4) — o ÚNICO `fetch` do canal.
 *
 * Sob demanda: só quando quem administra abre o sistema, no máximo a cada 6 h,
 * e 1 h depois de uma falha. Uma busca por vez por processo. O pedido é fixo e
 * igual para todos: sem cookie, sem versão do produto, sem identificador — e sem
 * cabeçalho que a telemetria escreveria por conta própria (ver `foraDaTelemetria`).
 *
 * Quem chama decide ANTES se a busca pode sair (canal ativo, chaves, estreia);
 * aqui só se confere de novo o que é barato e não depende do banco.
 *
 * A memória mora em `globalThis` pelo mesmo motivo do memo da marca: a rota e o
 * layout podem carregar cópias diferentes deste módulo.
 */
import * as Sentry from "@sentry/nextjs";

import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

import { verificarArquivo, type ArquivoAceito } from "./assinatura";
import { chavesEmVigor } from "./chaves";
import {
  CHAVE,
  avancarVerificador,
  gravarUmaVez,
  lerVerificador,
  type EstadoDoVerificador,
  type EstadoDosRecados,
} from "./estado";

export const ORIGEM_DOS_RECADOS = "https://raw.githubusercontent.com/melgarafael/recados/main/v1/publicado.json";

export const LIMITE_DO_CORPO_BYTES = 512 * 1024;
const TEMPO_MAXIMO_MS = 5_000;
const VALIDADE_DO_CACHE_MS = 6 * 60 * 60 * 1000;
const ESPERA_DEPOIS_DE_FALHA_MS = 60 * 60 * 1000;
/** Quantas vezes o aceite é refeito quando outro processo grava o verificador no meio. */
const TENTATIVAS_DE_ACEITE = 3;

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

/**
 * Roda o pedido FORA da telemetria. Com ela ligada, todo pedido de saída do
 * servidor ganha dois cabeçalhos de rastreio, e um deles carrega a chave pública
 * e a organização do Sentry de quem instalou — um identificador daquela
 * instalação, entregue a cada busca.
 *
 * Num escopo sem cliente o SDK não tem o que escrever no pedido: nem cabeçalho,
 * nem span. `suppressTracing` NÃO serve para isto: suspende os spans, e os
 * cabeçalhos continuam saindo (medido no SDK 11.27.0). Quem vigia, a cada troca
 * de versão do SDK, é `tests/unit/recados-pedido-sem-rastreio.test.ts`, que
 * confere o que CHEGA a um servidor HTTP de verdade.
 */
function foraDaTelemetria<T>(pedir: () => Promise<T>): Promise<T> {
  return Sentry.withScope((escopo) => {
    escopo.setClient(undefined);
    return pedir();
  });
}

/** Passo 1 da regra de aceitação: status 200, até 512 KB lidos em fluxo, JSON válido. */
async function baixar(): Promise<unknown> {
  const { url, init } = pedidoDosRecados();
  const resposta = await foraDaTelemetria(() => fetch(url, init));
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
  // "Já buscou?" é fato gravado ANTES de o primeiro pedido sair, dê ele certo ou
  // não. Sem o registro o pedido não sai: a tela diria "nunca buscou" de uma
  // instalação que já buscou. E não conta como tentativa — nenhuma foi feita.
  if (estado.primeiraBuscaEm === null && (await gravarUmaVez(CHAVE.PRIMEIRA_BUSCA_EM, agora)) === "erro") {
    logger.warn("recados: a primeira busca não pôde ser registrada — o pedido não saiu");
    return;
  }

  let corpo: unknown;
  try {
    corpo = await baixar();
  } catch (erro) {
    return falhou("indisponivel", agora, erro instanceof Error ? erro.message : String(erro));
  }

  const chaves = chavesEmVigor();
  let verificador: EstadoDoVerificador = {
    revogadas: estado.revogadas,
    pisos: estado.pisos,
    cru: estado.linhas.get(CHAVE.VERIFICADOR) ?? null,
  };
  for (let tentativa = 1; ; tentativa++) {
    const resultado = verificarArquivo(corpo, {
      chaves,
      revogadas: verificador.revogadas,
      pisos: verificador.pisos,
      agora,
    });
    if (resultado.situacao !== "aceito") return falhou(resultado.situacao, agora);

    // Revogações e marcas numa gravação só, ANTES de o arquivo valer. A gravação
    // só passa sobre o estado que foi lido: se outro processo gravou no meio, o
    // arquivo é verificado DE NOVO contra o que ele deixou. Ela é feita também
    // quando nada muda (o mesmo arquivo rebuscado): é o que confirma que o piso
    // usado na verificação ainda é o do banco. Sem gravar, o arquivo não vale.
    const gravou = await avancarVerificador(verificador, resultado.pisos, resultado.novasRevogadas);
    if (gravou === true) return aceitar(resultado.arquivo, resultado.conteudoNovo, resultado.novasRevogadas, agora);
    if (gravou === "erro" || tentativa === TENTATIVAS_DE_ACEITE) return falhou("erro_interno", agora);

    const relido = await lerVerificador(chaves.map((c) => c.id));
    if (relido === "erro") return falhou("erro_interno", agora);
    verificador = relido;
  }
}

async function aceitar(
  arquivo: ArquivoAceito,
  conteudoNovo: boolean,
  revogadas: readonly string[],
  agora: number,
): Promise<void> {
  const m = memoria();
  m.arquivo = arquivo;
  m.confirmadoEm = agora;
  m.ultimaTentativa = { situacao: "ok", em: agora };

  if (conteudoNovo) {
    await audit({
      action: "recados.recebidos",
      resourceType: "recados",
      metadata: {
        emitido_em: arquivo.emitidoEm,
        recados: arquivo.recados.length,
        descartados: arquivo.descartados,
        revogadas,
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
