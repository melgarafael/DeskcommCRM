/**
 * CONSULTAR A BASE SEMPRE ANTES DE RESPONDER — a chave por agente (#4358, saída 3).
 *
 * ─── O defeito que este módulo fecha ────────────────────────────────────────
 *
 * A busca da base é a ferramenta `search_knowledge`, e quem decide chamá-la é o
 * MODELO, a cada mensagem: não há `toolChoice` em lugar nenhum do harness. Quem
 * lê a tela do agente e marca o material espera que a resposta SAIA do material;
 * quando o modelo acha que sabe, ele responde de memória, e o acervo inteiro fica
 * decorativo. As saídas 1 e 2 da issue foram entregues no #4414 (texto honesto e
 * seletor do modo de leitura). Esta é a 3: uma chave POR AGENTE que obriga a
 * consulta antes de responder.
 *
 * ─── Por que a consulta é feita pelo CÓDIGO, e não por `toolChoice` ─────────
 *
 * O caminho óbvio seria forçar a ferramenta no primeiro passo
 * (`prepareStep` → `toolChoice: { type: 'tool', toolName: 'search_knowledge' }`).
 * Dois problemas, os dois medidos no SDK deste repo (`ai@7`, `ToolChoiceViolationError`):
 *
 *   1. a garantia passa a depender de o provedor obedecer — gateway
 *      OpenAI-compatível e modelo pequeno nem sempre marcam `tool_choice`;
 *   2. quando o modelo devolve TEXTO em vez da chamada, o SDK LANÇA e o turno
 *      inteiro morre: o cliente fica sem resposta por causa de uma opção que
 *      existia para melhorar a resposta.
 *
 * Aqui a consulta acontece ANTES de o modelo abrir a boca, com a última mensagem
 * do cliente, e o resultado entra no sufixo do turno como material de trabalho.
 * `searchKnowledge` nunca lança (`{ ok:false, error }`): a base fora do ar vira
 * instrução ao modelo, não silêncio. A ferramenta `search_knowledge` continua no
 * turno — o modelo pode refinar a busca quantas vezes quiser; o que ele não pode
 * mais é responder sem nunca ter consultado.
 *
 * ─── Modo `leitura_direta` fica de fora, de propósito ───────────────────────
 *
 * Nele o índice dos materiais já entra em TODO turno (`indice-de-conhecimento.ts`)
 * e a ferramenta de busca nem é montada. "Forçar a busca" ali prometeria o que o
 * modo não faz; a decisão devolve `false` e a tela explica isso na caixa.
 *
 * ─── Corte DECLARADO, nunca silencioso ──────────────────────────────────────
 *
 * Teto de trechos e de caracteres por trecho: o bloco entra em todo turno, e
 * material demais empurra a conversa para fora do contexto. Quando fica trecho de
 * fora, o bloco DIZ quantos — o modelo sabe que pode buscar de novo por eles.
 */
import type pg from 'pg';

import type { Logger } from '../obs/logger';
import type { PlanoDeConhecimentoDoTurno } from './modo-de-conhecimento';
import { searchKnowledge, type SearchKnowledgeResult } from './search-knowledge';

/** O nome da chave em `ai_agents.config` — a tela grava aqui e o turno lê daqui. */
export const CHAVE_DA_CONSULTA_OBRIGATORIA = 'consultar_base_sempre';

/** Cabeçalho do bloco injetado no sufixo do turno. Exportado: a prova cobra o literal. */
export const CABECALHO_DA_CONSULTA_ANTES_DE_RESPONDER =
  '## Base de conhecimento consultada neste turno';

/** O que o modelo tem de fazer com o que veio da consulta. */
export const INSTRUCAO_DA_CONSULTA_ANTES_DE_RESPONDER =
  'A consulta à base já foi feita, com a última mensagem do cliente, e os trechos abaixo são o que ' +
  'ela devolveu. Responda com base neles. O que não estiver nos trechos nem nos materiais da empresa ' +
  'não deve ser inventado: diga que vai confirmar.';

/** Consulta feita e sem trecho acima do limiar. */
export const FRASE_DA_CONSULTA_SEM_TRECHOS =
  'A consulta não encontrou trecho na base para esta mensagem. Não invente: o que não estiver escrito ' +
  'nos materiais da empresa fica para confirmar com a equipe.';

/** Consulta que não pôde ser feita (base fora do ar, sem chave de embedding). */
export const FRASE_BASE_INDISPONIVEL =
  'A consulta à base não pôde ser feita agora. Não invente: responda só com o que estiver escrito nos ' +
  'materiais da empresa e, no que depender deles, diga que vai confirmar.';

/** Quantos trechos entram no bloco. Acima disso o excedente é DECLARADO, não cortado em silêncio. */
export const LIMITE_DE_TRECHOS = 5;

/** Teto de caracteres por trecho: um material longo não pode engolir o turno. */
export const LIMITE_DE_CHARS_POR_TRECHO = 1_200;

/** Menor pergunta que vale uma consulta — `search_knowledge` exige 2 caracteres. */
export const CONSULTA_MINIMA = 2;

/**
 * Lê `ai_agents.config.consultar_base_sempre` com a direção segura: só o literal
 * `true` liga. Config ausente, `"sim"`, `1` ou qualquer outra coisa mantém o
 * comportamento de hoje — a opção não se liga por acidente.
 */
export function lerConsultaObrigatoria(config: unknown): boolean {
  if (config === null || typeof config !== 'object') return false;
  return (config as Record<string, unknown>)[CHAVE_DA_CONSULTA_OBRIGATORIA] === true;
}

/**
 * A decisão do turno: a chave precisa estar ligada E o plano do turno precisa
 * montar a busca. No `leitura_direta` (`montaBusca: false`) não há o que forçar —
 * o índice já entra em todo turno e a busca nem é montada.
 */
export function deveConsultarAntesDeResponder(entrada: {
  config: unknown;
  plano: Pick<PlanoDeConhecimentoDoTurno, 'montaBusca'>;
}): boolean {
  if (!lerConsultaObrigatoria(entrada.config)) return false;
  return entrada.plano.montaBusca;
}

/** Corta o texto do trecho no teto, marcando o corte (nunca um fim silencioso). */
function trechoDoBloco(texto: string): string {
  const limpo = texto.trim();
  return limpo.length <= LIMITE_DE_CHARS_POR_TRECHO
    ? limpo
    : `${limpo.slice(0, LIMITE_DE_CHARS_POR_TRECHO).trimEnd()}…`;
}

/**
 * O bloco do turno a partir do resultado da consulta. Puro: o mesmo resultado
 * devolve o mesmo texto, e é por isso que a prova consegue cobrar cada frase.
 */
export function blocoDaConsultaAntesDeResponder(
  resultado: SearchKnowledgeResult,
  consulta: string,
): string {
  const perguntou = consulta.trim();
  const linhas: string[] = [
    CABECALHO_DA_CONSULTA_ANTES_DE_RESPONDER,
    INSTRUCAO_DA_CONSULTA_ANTES_DE_RESPONDER,
    `Pergunta consultada: "${perguntou}"`,
  ];

  if (!resultado.ok) {
    linhas.push(FRASE_BASE_INDISPONIVEL, `Motivo informado pela busca: ${resultado.error.message}`);
    return linhas.join('\n');
  }
  if (resultado.results.length === 0) {
    linhas.push(FRASE_DA_CONSULTA_SEM_TRECHOS);
    return linhas.join('\n');
  }

  const noBloco = resultado.results.slice(0, LIMITE_DE_TRECHOS);
  for (const trecho of noBloco) {
    const de = trecho.source_name?.trim() ? trecho.source_name.trim() : 'material da empresa';
    linhas.push(`- (${de}) ${trechoDoBloco(trecho.content)}`);
  }
  const fora = resultado.results.length - noBloco.length;
  if (fora > 0) {
    linhas.push(
      `+${fora} ${fora === 1 ? 'trecho' : 'trechos'} fora do bloco — use search_knowledge com uma ` +
        'pergunta mais específica se precisar deles.',
    );
  }
  return linhas.join('\n');
}

/**
 * A consulta do turno, de ponta a ponta: decide, busca e devolve o bloco.
 *
 * Devolve `null` quando não há o que fazer — chave desligada, modo sem busca, ou
 * mensagem curta demais. `null` é o caminho de HOJE, byte a byte: nenhum turno
 * sem a chave paga uma consulta a mais.
 *
 * `buscar` é injetável para a prova não precisar de banco; em produção é sempre
 * `searchKnowledge`, a MESMA função da ferramenta do turno (uma régua só de
 * materiais, `topK` e limiar).
 */
export async function consultarAntesDeResponder(
  args: {
    /** `ai_agents.config` — a chave lida é `consultar_base_sempre`. */
    config: unknown;
    plano: Pick<PlanoDeConhecimentoDoTurno, 'montaBusca'>;
    /** A última mensagem do cliente — é a pergunta que a consulta leva. */
    consulta: string;
    organizationId: string;
    knowledgeSourceIds: readonly string[];
    kbVersionId: string | null;
    topK: number;
    threshold: number;
    jobId?: string | null;
    agentId?: string | null;
  },
  deps: {
    pool: pg.Pool;
    /** O embed do turno (a prova injeta um sem provedor). */
    embed?: typeof import('@/lib/ai/embed').embedText;
    log?: Logger;
    buscar?: typeof searchKnowledge;
  },
): Promise<{ bloco: string; resultado: SearchKnowledgeResult } | null> {
  if (!deveConsultarAntesDeResponder({ config: args.config, plano: args.plano })) return null;
  const consulta = args.consulta.trim();
  if (consulta.length < CONSULTA_MINIMA) return null;

  const buscar = deps.buscar ?? searchKnowledge;
  const resultado = await buscar(
    deps.pool,
    {
      organizationId: args.organizationId,
      knowledgeSourceIds: [...args.knowledgeSourceIds],
      kbVersionId: args.kbVersionId,
      query: consulta,
      topK: args.topK,
      threshold: args.threshold,
      jobId: args.jobId ?? null,
      agentId: args.agentId ?? null,
    },
    { embed: deps.embed, log: deps.log },
  );

  return { bloco: blocoDaConsultaAntesDeResponder(resultado, consulta), resultado };
}
