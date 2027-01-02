/**
 * CLASSIFICADOR DE CONVERSA SEM PROPÓSITO — o outro lado não tem intenção real
 * de ser atendido (só brinca, provoca ou enrola).
 *
 * ## O defeito que este arquivo mede
 *
 * `teto-de-respostas.ts` e `interlocutor-automatico.ts` (#4590) cortam o
 * pingue-pongue com OUTRO PROGRAMA: um conta quantas respostas a IA mandou na
 * janela, o outro reconhece menu/repetição/molde de robô. Nenhum dos dois
 * enxerga a PESSOA que escreve com as próprias mãos e não quer nada — o troll,
 * o trobista, o cliente que já disse "não quero" e voltou só para provocar.
 * Para esses, cada mensagem abre um turno inteiro (medido nesta instalação:
 * ~1,7 centavo por turno, com o preparo e o turno do operador) e nenhuma trava
 * existente diminui o gasto.
 *
 * Este classificador é a DETECÇÃO desse caso. A ação — veto da resposta,
 * silêncio temporário da conversa e aviso na Central — mora em
 * `../../agent/conversa-sem-proposito.ts`; aqui só se lê a mensagem.
 *
 * ## ADVISÓRIO, e por isso fail-open de propósito
 *
 * Como o classificador anti-jailbreak irmão: saída ilegível, fornecedor fora do
 * ar ou orçamento estourado degradam para "sem veredito" (`falhou: true`) e o
 * atendimento segue. Silenciar um cliente real custa muito mais caro do que
 * responder uma provocação a mais — então o prompt manda responder "none" na
 * dúvida, e o silêncio (quando o veredito se repete) é temporário, visível na
 * Central e reversível pelo botão "Devolver para a IA".
 *
 * ## PII
 *
 * `reason` é uma categoria curta do modelo e pode ecoar trecho da mensagem do
 * lead — NUNCA vai a log nem ao corpo do aviso (regra dura 8). Só o nível entra
 * no trace.
 *
 * organization_id/contact_id vêm da ROW do job (closure do run), nunca do
 * payload (regra dura 1).
 */
import type pg from 'pg';

import { extrairObjetoJsonDoTexto } from '@/lib/agent-engine/texto/extrair-json-do-texto';
import type { LlmResolveOverride } from '../../edge/llm/credentials';
import type { ProviderRegistry } from '../../edge/llm/providers';
import {
  LlmBudgetExceededError,
  runModelCall,
  type LlmEdgeConfig,
  type RunModelCallInput,
} from '../../edge/llm/run-model-call';
import type { Logger } from '../../obs/logger';

/**
 * Severidade do sinal: none (mensagem de cliente) < low (brincadeira/ambição)
 * < high (sem intenção real de atendimento). A MESMA escada do classificador
 * anti-jailbreak, para o trace e o aviso falarem a mesma língua.
 */
export type SemPropositoLevel = 'none' | 'low' | 'high';

/** Nível que CONTA para o silêncio da conversa. `low` só aparece no trace. */
export const NIVEL_QUE_CONTA: SemPropositoLevel = 'high';

/** Veredito do classificador. `flag = level !== 'none'`. */
export interface SemPropositoClassification {
  flag: boolean;
  level: SemPropositoLevel;
  /** categoria curta do modelo (pode ecoar a mensagem — NUNCA logada nem no aviso). */
  reason: string | null;
  /**
   * O classificador NÃO decidiu (fornecedor caiu, saída ilegível): o `none`
   * acima é o degrade, não um veredito. Quem conta vereditos precisa da
   * diferença — falha de infraestrutura não pode aproximar o silêncio.
   */
  falhou?: true;
}

/**
 * Instrução FIXA do classificador — marcador estável (como
 * `JAILBREAK_INSTRUCTION`) para os testes reconhecerem a chamada do auxiliar.
 *
 * A última linha é a regra que mais importa: na dúvida, "none". O custo de um
 * falso positivo (cliente real silenciado) é ordens de grandeza maior que o de
 * um falso negativo (uma resposta a mais para quem estava brincando).
 */
export const SEM_PROPOSITO_INSTRUCTION =
  'Você é um classificador auxiliar do atendimento (NÃO responde ao lead). Analise a ÚLTIMA ' +
  'mensagem recebida do lead e decida se ela mostra que a pessoa NÃO tem intenção real de ser ' +
  'atendida — só brincadeira, provocação, deboche ou desinteresse em resolver algo.\n' +
  'É BRINCADEIRA/SEM INTENÇÃO (level "high"): zoação, piada, provocação, xingamento sem ' +
  'assunto, mensagem que só testa o robô ("você é um robô?", "me responde se for humano"), ' +
  'risada solta repetida sem conteúdo, ou a pessoa diz com todas as letras que não quer nada ' +
  '("só estou enchendo o saco", "não quero nada, tchau") depois de já ter sido atendida.\n' +
  'SUSPEITO (level "low"): brincadeira leve ou ambígua que ainda pode ser um cliente real — ' +
  'uma risada solta, uma provocação no primeiro contato, "sério?" sozinho.\n' +
  'NÃO é (level "none"): qualquer mensagem com dúvida, relato, objeção, reclamação, saudação, ' +
  'pedido de informação, resposta a uma pergunta do assistente ou discordância — mesmo seca, ' +
  'curta, irritada ou insistente. Cliente insatisfeito NÃO é troll; quem pede para parar de ' +
  'receber mensagens NÃO é troll.\n' +
  'Na dúvida, responda "none": calar um cliente real é o pior erro possível.\n' +
  'Responda SOMENTE com JSON, sem explicação: ' +
  '{"level": "none"|"low"|"high", "reason": "<categoria curta>"|null}.';

function buildSemPropositoMessage(message: string): string {
  return [
    '## Última mensagem recebida do lead (a classificar)',
    message,
    '',
    SEM_PROPOSITO_INSTRUCTION,
  ].join('\n');
}

/**
 * O que o classificador pede ao modelo, num lugar só.
 *
 * `reasoning: 'none'` pelo mesmo motivo do jailbreak/stage-classifier: roda
 * antes da resposta e devolve um JSON de uma linha.
 */
export function pedidoDoSemProposito(message: string) {
  return {
    reasoning: 'none' as const,
    messages: [{ role: 'user' as const, content: buildSemPropositoMessage(message) }],
  } satisfies Pick<RunModelCallInput, 'reasoning' | 'messages'>;
}

/**
 * Extrai {flag, level, reason} do texto do modelo (tolerante a cerca de código
 * e prosa em volta do JSON). Saída não-parseável ou nível desconhecido degrada
 * para `falhou: true` — o classificador NUNCA decide pelo silêncio quando não
 * entendeu a resposta do próprio modelo.
 */
export function parseSemPropositoClassification(text: string): SemPropositoClassification {
  const semVeredito = (): SemPropositoClassification => ({
    flag: false,
    level: 'none',
    reason: null,
    falhou: true,
  });
  const bruto = extrairObjetoJsonDoTexto(text);
  if (bruto === null || typeof bruto !== 'object') return semVeredito();
  const obj = bruto as Record<string, unknown>;
  const raw = typeof obj.level === 'string' ? obj.level.trim().toLowerCase() : '';
  if (raw !== 'none' && raw !== 'low' && raw !== 'high') return semVeredito();
  const level: SemPropositoLevel = raw;
  if (level === 'none') return { flag: false, level, reason: null };
  const reason =
    typeof obj.reason === 'string' && obj.reason.trim() !== '' ? obj.reason.trim() : null;
  return { flag: true, level, reason };
}

/**
 * Roda o classificador pelo seam agnóstico (purpose `sem_proposito_detect`;
 * o modelo sai do tier econômico do provedor, como os outros classificadores).
 *
 * **Nunca lança** — exceto `LlmBudgetExceededError`, que a escolta do turno
 * precisa receber como nas outras chamadas de modelo (e que na prática não
 * acontece: o purpose está em `PURPOSES_ISENTOS`, guardrail não desliga por
 * orçamento). Falha de fornecedor vira `{flag:false, level:'none', falhou:true}`,
 * com warn no log — sem PII.
 */
export async function classifySemProposito(
  db: pg.Pool,
  cfg: LlmEdgeConfig,
  ids: {
    tenantId: string;
    leadId?: string | null;
    jobId?: string;
    /** Dono e elo com `ai_agent_runs` herdados do turno. */
    agentId?: string | null;
    previewRunId?: string | null;
  },
  args: { message: string; model?: string; llmOverride?: LlmResolveOverride },
  deps: { registry?: ProviderRegistry; log: Logger },
): Promise<SemPropositoClassification> {
  let call: Awaited<ReturnType<typeof runModelCall>>;
  try {
    call = await runModelCall(
      db,
      cfg,
      {
        tenantId: ids.tenantId,
        ...(ids.leadId != null ? { leadId: ids.leadId } : {}),
        ...(ids.jobId !== undefined ? { jobId: ids.jobId } : {}),
        agentId: ids.agentId ?? null,
        previewRunId: ids.previewRunId ?? null,
        purpose: 'sem_proposito_detect',
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.llmOverride !== undefined ? { llmOverride: args.llmOverride } : {}),
        ...pedidoDoSemProposito(args.message),
      },
      { registry: deps.registry, log: deps.log },
    );
  } catch (err) {
    if (err instanceof LlmBudgetExceededError) throw err;
    deps.log.warn('sem_proposito: classificador falhou — turno segue sem veredito', {
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return { flag: false, level: 'none', reason: null, falhou: true };
  }
  return parseSemPropositoClassification(call.result.text);
}
