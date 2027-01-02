import {carimboExigido,claimOfJob,type JobClaim} from "../queue/claim";
import {MOTIVO_DA_JANELA_DE_24H_FECHADA,MOTIVO_DO_ENVIO_INCERTO,resultadoDoEnvioDoFollowup} from "../edge/crm/send-ledger";
import { parseServiceBoundary } from "@/lib/atendimento/fronteira";
import { requireCurrentServiceBoundary } from "@/lib/atendimento/fronteira-server";
import { falasDaEquipeNoFim, ultimaFalaEDaEquipe } from "@/lib/escalacao/fala-da-equipe";
import { TIPOS_QUE_NAO_SAO_FALA } from "@/lib/escalacao/devolucao-ao-rodizio";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";
/**
 * Handler do job `followup_turn` (F3-03; blueprint 1.3) — a peça BUILD da
 * continuidade. A F3-01 (cron persistente) dispara e a F3-02 (tool schedule_followup)
 * agenda a promessa; aqui, NO DISPARO, o harness COMPUTA o delta temporal e injeta o
 * bloco de re-entrada ANTES do turno: "passaram N dias desde a última resposta, você
 * prometeu X, motivo Y, a última coisa que o lead disse foi Z". É a lacuna confirmada
 * em OpenClaw/Hermes que transforma continuação fria em retomada natural.
 *
 * Reusa runAgentTurn (F2-09) por inteiro — sessão fresca, loop de tools, checkpoint,
 * veto. A diferença no PROMPT é a abertura: o bloco temporal entra no SUFIXO (messages),
 * DEPOIS do prefixo cacheável (system do playbook + tools — F2-17), então não
 * invalida o cache org-wide. O delta é RELATIVO ao now do run (clock injetável),
 * nunca persistido estático.
 *
 * A outra diferença é o PONTO DE IA: a chamada principal de um job `followup_turn`
 * sai como `followup_turn`, não `agent_turn` (o turno decide pelo `kind` do job, em
 * `executarTurnoDoAgente`). É o que deixa o painel de provedores escolher um modelo
 * só para o follow-up — sem escolha, vale o da versão publicada, como antes — e o
 * que separa o custo dele em `llm_calls`.
 *
 * Ids de envio (conversa + número) vêm da ROW do lead no harness (fonte confiável),
 * NUNCA do payload do modelo — o cron só carrega o snapshot da promessa (F3-02).
 */
import { z } from 'zod';
import type pg from 'pg';

import { withFields } from '../obs/logger';
import type { JobRow } from '../queue/queue';
import { rescheduleJob } from '../queue/queue';
import {
  corpoDaMensagem,
  getLeadContext,
  textoDoClienteNaUltimaMensagem,
  type LeadContext,
  type LeadContextMessage,
} from '../edge/crm/get-lead-context';
import { WahaChannelAdapter } from '../edge/channel/waha-adapter';
import { applySendOutcome } from '../edge/crm/send-message';
import { runBeforeSend } from '../guardrails/before-send';
import { definicaoNaConexao } from '@/lib/channels/linha-do-espelho';
import { aJanelaRegulatoriaSeAplica, estadoDaJanela } from '@/lib/channels/janela';
import { capacidadesDeMidiaDoCanal, type ChannelCapabilities } from '@/lib/channels/capabilities';
import { renderTemplateBody } from '@/lib/channels/meta/render-template';
import { contextoDoContato, renderizarTextoDeFollowup } from '@/lib/automation/texto-do-followup';
import {
  aplicarEnviarComo,
  midiaAceitaLegenda,
  MODOS_DE_ENVIAR_COMO,
  tipoDoEnvioNoCanal,
  type EnviarComo,
  type TipoDaMidiaEnviada,
} from '@/lib/messaging/media/enviar-como';
import {
  assinadorDoStorage,
  bolhasDoPasso,
  midiasDaRespostaRapida,
  prepararMidiasDaRespostaRapida,
  type AssinadorDeMidiaDaResposta,
} from '@/lib/followup/midia-da-resposta-rapida';
import { resolverMidiaDoPasso } from '@/lib/followup/midia-do-passo';
import { isStatusSendable } from '@/lib/channels/meta/template-binding';
import { deriveTemplateContract } from '@/lib/channels/meta/template-contract';
import {
  resolverVariaveisDoModelo,
  variaveisDoModeloSchema,
  type VariaveisDoModelo,
} from '@/lib/channels/meta/variaveis-do-fluxo';
import { nomeDoContato } from '@/lib/contacts/rotulo-do-contato';
import { camadaLigada, lerCamadasDaOrg } from '../guardrails/camadas-da-org';
import { classifyPromise } from '../guardrails/promise/semantic';
import { scheduleCronJob } from '../cron/scheduler';
import { janelaDeEnvioAberta, proximaAberturaDaJanela } from '../pacing/engine';
import { loadChannelKnobs } from '../pacing/store';
import {
  JobSettledError,
  ritualBlocks,
  runAgentTurn,
  type InboundTurnDeps,
  type LeadCheckpointRow,
} from './inbound-turn';
import { isLeadInHandoff } from './human-handoff';
import { AgendaPuladoError, MOTIVO_DO_PULO, decidirNoEnvio } from '@/lib/agenda/escolha-no-envio';
import { escolhaDoFluxoPg } from '@/lib/agenda/escolha-no-envio-leitura';
import { protecaoAgendaPg } from '@/lib/agenda/protecao-followup';
import { aplicarPessoaNoComandoAoTurno } from '@/lib/followup/pessoa-no-comando-no-turno';
import { desfechoDoVetoNoWorker } from '@/lib/followup/desfecho-do-veto';
import { liberaEnvioComODono } from '@/lib/followup/envio-com-o-dono';
import { fusoDaOrganizacao } from './fuso-da-org';
import {
  MOTIVO_DO_MODELO_DISPENSADO,
  carenciaDoAmbiente,
  decidirAntesDoModeloPago,
  jaEsperouPelaCarencia,
  lerJanelaDaConversa,
  rastroDaCarencia,
} from './carencia-antes-do-modelo';
import {
  followupPublicadoDoEnrollment,
  proximaAberturaDoFollowup,
} from './janela-de-followup';
import type { LeadStateRow } from './lead-state';
import { loadReentryTemplate, pickReentryVariant } from './reentry-template';
import {
  classifyFollowupReply,
  planFollowupTiming,
  type EsperaParaPlanejar,
  type PropostaDeEsperaBruta,
} from './followup-flow-classify';
import { consultarJevNoFollowup } from '@/lib/ai/decisao/followup';
import { enviarComSaidaConfiguravel } from "@/lib/prospecting/saida-configuravel";
import { redacaoQuePassaNaJanela } from "@/lib/followup/variacoes-do-passo";
import { loadRecentCopies, loadSpinningKnobs } from "../spinning/store";
import { chaveDaCopia } from "../spinning/chave-da-copia";
import { carregarBlocoDoNegocio } from './negocio-do-followup';
import { semACitacao } from './citacao-da-bolha';


const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * #4429 — QUANTO ESPERAR quando a janela de repetição recusa todas as redações
 * do passo, e QUANTAS VEZES insistir.
 *
 * Uma hora porque a janela é das últimas cópias do NÚMERO e só anda com envios:
 * em uma hora o número já mandou outras mensagens (outra inscrição, outro passo)
 * e a candidata que colidia pode passar. Não é o relógio que resolve — é o
 * tráfego do número. O passo continua DEVENDO o envio nesse meio-tempo.
 *
 * O TETO existe para não trocar um defeito por outro: sem ele, um passo de texto
 * único repetido para sempre ficaria re-agendando de hora em hora e a inscrição
 * nunca fecharia. Depois de três tentativas o passo encerra com o motivo — o
 * comportamento de antes, agora só depois de a janela ter tido chance de andar.
 */
const ESPERA_POR_REPETICAO_MS = HOUR_MS;
const MAX_ADIAMENTOS_POR_REPETICAO = 3;

/**
 * Payload que o cron enfileira no disparo (F3-02 grava reason/promise/promised_at/
 * context_snapshot). Tolerante: um follow-up de origem futura (re-entrada iniciada
 * pelo sistema, sem promessa registrada) enfileira sem esses campos e ainda roda —
 * acc3 (variante mínima, sem promessa inventada).
 */
export const followupTurnPayloadSchema = z
  .object({
    reason: z.string().optional(),
    promise: z.string().optional(),
    promised_at: z.string().optional(),
    context_snapshot: z.string().nullable().optional(),
    // F3-04: 'template' = re-entrada DETERMINÍSTICA — envia a variante versionada
    // direto pela cadeia de guardrails, sem LLM (custo $0, blueprint). Ausente/'agent'
    // = run normal do agente (comportamento F3-03 intocado).
    // 'retomada' = a equipe devolveu o atendimento ao agente e a última fala é
    // dela (lib/escalacao/retomada-ao-devolver.ts enfileira). O agente continua
    // de onde a pessoa parou — ver `runRetomadaAoDevolver`.
    mode: z.enum(['agent', 'template', 'retomada']).optional(),
    // Onda 5 (Task 5.1): turno DIRIGIDO POR FLUXO (lib/followup/engine.ts enfileira
    // este payload, campo a campo IDÊNTICO ao FollowupJobRequest.payload de lá).
    // Presente ⇒ ramo guardado em runFlowDrivenTurn; ausente ⇒ comportamento LEGADO
    // (schedule_followup / F3-03 / F3-04) intocado — nem lido.
    followup_enrollment_id: z.string().uuid().optional(),
    node_id: z.string().min(1).optional(),
    purpose: z.enum(['send_message', 'classify', 'plan_timing']).optional(),
    prompt_hint: z.string().optional(),
    /** action mode `text` — enviado pela cadeia de guardrails, sem LLM. */
    fixed_body: z.string().min(1).max(4000).optional(),
    /**
     * #4429 — AS OUTRAS REDAÇÕES DO MESMO PASSO, na ORDEM DA VEZ (a preferida
     * primeiro, que é o `fixed_body`). O turno escolhe entre elas com a janela de
     * repetição na mão, na hora do envio. Ausente = uma redação só: o job antigo,
     * já enfileirado, e o passo sem variação seguem byte a byte como antes.
     */
    fixed_variacoes: z.array(z.string().min(1).max(4000)).max(10).optional(),
    /**
     * #2734 — mídia OPCIONAL (imagem, vídeo, áudio ou documento, #2972) por URL
     * do passo `action`/`text`; o `fixed_body` vira a LEGENDA. Opcional: payloads
     * antigos seguem válidos.
     */
    fixed_media_url: z.string().url().max(2000).optional(),
    /** COMO o anexo aparece no WhatsApp (figurinha / nota de vídeo). Ausente nos jobs antigos. */
    fixed_enviar_como: z.enum(MODOS_DE_ENVIAR_COMO).optional(),
    /**
     * #5277 (item 1) — o arquivo subido PELA TELA do passo, como caminho do
     * bucket privado. Assinado no ENVIO (`resolverMidiaDoPasso`), nunca no
     * enfileiramento: a espera de um follow-up é de dias e a URL morreria antes.
     * Ausente nos jobs já enfileirados — eles seguem byte a byte como antes.
     */
    fixed_media_storage_path: z.string().min(1).max(500).optional(),
    /** action mode `template` — `message_templates` (texto) ou `meta_templates` (modelo aprovado do canal). */
    template_id: z.string().uuid().optional(),
    /** action mode `template` — de onde sai cada variável do modelo aprovado (nome do contato, campo do negócio). */
    template_values: variaveisDoModeloSchema.optional(),
    /** action mode `ai_message` — modelo aprovado que sai no lugar da IA com a janela de 24 h fechada. */
    fallback_template_id: z.string().uuid().optional(),
    /**
     * #6130 — quantas bolhas do passo já saíram pelos jobs anteriores. Gravado
     * por `rescheduleReentry`; ausente = nenhuma.
     */
    bolhas_ja_entregues: z.number().int().min(0).optional(),
    volta_index: z.number().int().optional(),
    volta_total: z.number().int().optional(),
    classes: z.array(z.string()).optional(),
    hint: z.string().optional(),
    // purpose 'plan_timing': as esperas adaptativas do fluxo inteiro, na ordem.
    waits: z
      .array(
        z.object({
          node_id: z.string().min(1),
          label: z.string(),
          min_ms: z.number().int(),
          max_ms: z.number().int(),
          guidance: z.string().optional(),
        }),
      )
      .optional(),
  })
  .passthrough();

/** Resultado de um turno dirigido por fluxo — espelha `TurnResult` de lib/followup/turn-bridge.ts
 *  (agent-engine não importa followup/* — regra dura de dependência numa direção só). */
export type FollowupFlowTurnResult =
  | { kind: 'sent' }
  | { kind: 'skipped'; reason: string }
  | { kind: 'classified'; class: string }
  /** Classificar sem resposta ao envio do fluxo: nada a concluir, só o rastro da espera. */
  | { kind: 'awaiting_reply' }
  /**
   * O envio ficou estacionado até `until` (janela fechada) — nem saiu, nem foi
   * recusado. `janelaRegulatoria` é o ESCOPO do canal deste turno: só ele
   * autoriza o dossiê a falar em janela de 24 h (ver `aJanelaRegulatoriaSeAplica`).
   */
  | { kind: 'deferred'; until: Date; reason: string; janelaRegulatoria?: boolean }
  | { kind: 'planned'; propostas: PropostaDeEsperaBruta[]; modelo: string };

/**
 * `InboundTurnDeps` + o callback que fecha o turno dirigido por fluxo de volta
 * no enrollment. Ausente (deps antigo, sem o campo) ⇒ o ramo de fluxo lança um
 * erro claro em vez de silenciosamente não persistir nada — falha alto e cedo,
 * nunca um turno "concluído" que a ponte nunca soube que aconteceu.
 */
export interface FollowupTurnDeps extends InboundTurnDeps {
  completeFollowupTurn?: (
    pool: pg.Pool,
    input: { organizationId: string; enrollmentId: string; nodeId: string; jobId?: string; jobClaim?:JobClaim; result: FollowupFlowTurnResult },
  ) => Promise<void>;
}

/** Duração humana pt-br do intervalo desde a última resposta — só ordem de grandeza. */
function humanizeElapsed(ms: number): string {
  if (ms >= DAY_MS) {
    const days = Math.floor(ms / DAY_MS);
    return days === 1 ? '1 dia' : `${days} dias`;
  }
  if (ms >= HOUR_MS) {
    const hours = Math.floor(ms / HOUR_MS);
    return hours === 1 ? '1 hora' : `${hours} horas`;
  }
  return 'menos de uma hora';
}

/**
 * Bloco temporal de re-entrada. Com promessa → variante completa; sem promessa →
 * variante mínima coerente (acc3), nunca uma promessa inventada. O delta N dias é
 * medido do `now` (clock do run) até a última resposta do lead (última inbound do
 * contexto); sem inbound no contexto, cai numa abertura de retomada sem delta.
 */
export function buildTemporalBlock(input: {
  now: Date;
  reason?: string | undefined;
  promise?: string | undefined;
  promisedAt?: string | undefined;
  lastInbound: { body: string; sentAt: string } | null;
}): string {
  const parts: string[] = [];

  if (input.lastInbound !== null) {
    const elapsedMs = input.now.getTime() - Date.parse(input.lastInbound.sentAt);
    parts.push(
      Number.isNaN(elapsedMs)
        ? 'Você está retomando o contato com o lead após o intervalo combinado.'
        : `Passaram ${humanizeElapsed(Math.max(0, elapsedMs))} desde a última resposta do lead.`,
    );
  } else {
    parts.push('Você está retomando o contato com o lead; não há resposta recente registrada na conversa.');
  }

  const promise = input.promise?.trim();
  if (promise) {
    parts.push(
      input.promisedAt ? `Você prometeu: ${promise} (para ${input.promisedAt}).` : `Você prometeu: ${promise}.`,
    );
  }

  const reason = input.reason?.trim();
  if (reason) {
    parts.push(`Motivo do follow-up: ${reason}.`);
  }

  if (input.lastInbound !== null) {
    parts.push(`A última coisa que o lead disse foi: "${input.lastInbound.body}".`);
  }

  return parts.join(' ');
}

/** Abertura do follow-up: bloco temporal no topo do sufixo + o ritual padrão. */
function buildFollowupOpeningMessage(
  temporalBlock: string,
  previous: LeadCheckpointRow | null,
  leadState: LeadStateRow | null,
  context: LeadContext,
  notesIndexBlock: string,
  projeta = false,
): string {
  return [
    'Follow-up agendado: você havia combinado retornar a este lead — NÃO houve nova mensagem dele desde então.',
    '',
    '## Contexto temporal do follow-up',
    temporalBlock,
    '',
    ...ritualBlocks(previous, leadState, context, notesIndexBlock, projeta),
    '',
    'Retome a conversa com naturalidade usando a tool send_message — NUNCA escreva a resposta como texto direto',
    '(texto fora de tool é descartado pelo runtime). Use get_lead_context se precisar reler o contexto.',
    'Houve avanço REAL no funil neste turno? Marque-o com update_lead_state (só o próximo estágio válido).',
    'Aprendeu algo durável sobre o lead? Salve com save_lead_note (a headline entra no índice de memória).',
  ].join('\n');
}

/**
 * Abertura do passo de IA de um FLUXO de follow-up. PURA, exportada para teste.
 *
 * Não reusa o cabeçalho de `buildFollowupOpeningMessage` ("você havia combinado
 * retornar a este lead") porque, num fluxo, ele é FALSO na maioria dos casos: o
 * passo sai porque a EQUIPE armou o fluxo (card entrou numa etapa, silêncio,
 * acionamento manual), não por uma promessa do agente. Medido: num fluxo de
 * boas-vindas por etapa, com o contato sem conversa nenhuma, o modelo leu a
 * promessa inventada e escreveu "aquela obra que conversamos".
 *
 * A ordem: o ritual (histórico, estado), o NEGÓCIO e só então a orientação do
 * passo — a instrução do dono do fluxo é a última palavra.
 */
export function buildFlowStepOpeningMessage(
  temporalBlock: string,
  ritual: string[],
  negocioBlock: string,
  promptHint: string | undefined,
): string {
  const partes = [
    'Passo de um fluxo de follow-up: a equipe configurou esta mensagem para sair agora. Não presuma',
    'conversa nem combinado que não estejam no histórico abaixo — se o histórico está vazio, este é o primeiro contato.',
    '',
    '## Contexto temporal do follow-up',
    temporalBlock,
    '',
    ...ritual,
    '',
  ];
  if (negocioBlock !== '') partes.push(negocioBlock, '');
  partes.push(
    'Escreva a mensagem usando a tool send_message — NUNCA escreva a resposta como texto direto',
    '(texto fora de tool é descartado pelo runtime). Use get_lead_context se precisar reler o contexto.',
    'Houve avanço REAL no funil neste turno? Marque-o com update_lead_state (só o próximo estágio válido).',
    'Aprendeu algo durável sobre o lead? Salve com save_lead_note (a headline entra no índice de memória).',
  );
  if (promptHint) partes.push('', '## Orientação do passo do fluxo', promptHint);
  return partes.join('\n');
}

/** Última mensagem inbound do contexto (a "última coisa que o lead disse" — Z). */
function lastInboundOf(context: LeadContext): { body: string; sentAt: string } | null {
  for (let i = context.messages.length - 1; i >= 0; i -= 1) {
    const m = context.messages[i]!;
    if (m.direction === 'inbound') {
      return { body: m.body, sentAt: m.sent_at };
    }
  }
  return null;
}

/**
 * A última inbound, mas SÓ se veio depois da última outbound — "nada de novo
 * desde a última vez que falamos" vira `null` (onda 5: o classify SÓ tem algo
 * pra classificar quando o lead respondeu DEPOIS do nosso último envio).
 */
function lastInboundSinceLastOutbound(context: LeadContext): LeadContextMessage | null {
  let lastOutboundAt: number | null = null;
  for (const m of context.messages) {
    if (m.direction === 'outbound') lastOutboundAt = Date.parse(m.sent_at);
  }
  for (let i = context.messages.length - 1; i >= 0; i -= 1) {
    const m = context.messages[i]!;
    if (m.direction === 'inbound') {
      const at = Date.parse(m.sent_at);
      return lastOutboundAt === null || at > lastOutboundAt ? m : null;
    }
  }
  return null;
}

/**
 * Quando o fluxo fechou o seu último envio (`action_sent`) — o marco a partir do
 * qual o que o lead escreve é RESPOSTA ao fluxo. `null` quando o fluxo ainda não
 * mandou nada (classificar logo depois do acionamento).
 */
async function envioDoFluxoFechadoEm(pool: pg.Pool, orgId: string, enrollmentId: string): Promise<Date | null> {
  const { rows } = await pool.query<{ fechado_em: Date | null }>(
    `select max(created_at) as fechado_em from followup_enrollment_events
      where organization_id = $1 and enrollment_id = $2 and event_type = 'action_sent'`,
    [orgId, enrollmentId],
  );
  return rows[0]?.fechado_em ?? null;
}

/**
 * A resposta do lead ao envio DO FLUXO: a última inbound com texto depois da
 * mensagem que o fluxo mandou — mesmo que o agente ou uma pessoa tenha
 * respondido no meio. "Depois do último outbound de qualquer um"
 * (`lastInboundSinceLastOutbound`) perdia exatamente o caso comum numa
 * organização com agente ativo: o lead responde, o agente responde antes de o
 * job de classificar rodar, e a resposta some — o fluxo saía por "sem resposta"
 * com o cliente tendo respondido.
 *
 * A mensagem do fluxo é o último outbound até `envioFechadoEm` (o passo de envio
 * fecha DEPOIS de a mensagem sair). A POSIÇÃO no histórico decide, não o
 * horário: `sent_at` aqui vem truncado no segundo, e a resposta que chega no
 * mesmo segundo do fechamento continua depois da mensagem na lista.
 *
 * Mídia usa o corpo que o contexto já compõe (transcrição/descrição quando
 * houver); inbound sem texto nenhum não vira pergunta ao modelo.
 *
 * ponytail: se a mensagem do fluxo saiu da janela do histórico (`historyLimit`),
 * vale o horário, no segundo — a resposta que chegou entre o envio e o
 * fechamento do passo fica de fora só nesse caso.
 */
function respostaAoEnvioDoFluxo(context: LeadContext, envioFechadoEm: Date): LeadContextMessage | null {
  const limite = envioFechadoEm.getTime();
  const envio = context.messages.findLastIndex((m) => m.direction === 'outbound' && Date.parse(m.sent_at) <= limite);
  const piso = Math.floor(limite / 1000) * 1000;
  const resposta = context.messages
    .slice(envio + 1)
    .findLast((m) => m.direction === 'inbound' && m.body.trim() !== '' && (envio >= 0 || Date.parse(m.sent_at) >= piso));
  return resposta ?? null;
}

/**
 * O id, em `messages`, da resposta que o contexto escolheu — o contexto não o
 * carrega (ele vai inteiro ao modelo, e um id por mensagem seria ruído pago).
 * Pela conversa do contexto, pelo texto e pelo segundo em que chegou: o
 * `sent_at` do contexto vem truncado no segundo (`isoLocalComOffset`). Duas
 * respostas iguais no mesmo segundo são a mesma resposta para quem compara, e a
 * ordem é a do histórico (`sent_at desc, id desc`). `null` quando não acha — a
 * única mensagem que não cabe no orçamento sai do contexto cortada ao meio.
 */
async function idDaResposta(
  pool: pg.Pool,
  orgId: string,
  conversationId: string | null,
  resposta: LeadContextMessage,
): Promise<string | null> {
  if (conversationId === null) return null;
  const { rows } = await pool.query<{ id: string }>(
    `select id from messages
      where organization_id = $1 and conversation_id = $2 and direction = 'inbound' and body = $3
        and sent_at >= $4::timestamptz and sent_at < $4::timestamptz + interval '1 second'
      order by sent_at desc, id desc
      limit 1`,
    [orgId, conversationId, semACitacao(resposta.body), resposta.sent_at],
  );
  return rows[0]?.id ?? null;
}

/**
 * Handler de `followup_turn` para o registry do daemon (main.ts). Resolve os ids de
 * envio da row do lead (nunca do payload) e injeta o bloco temporal no sufixo antes
 * de delegar ao núcleo compartilhado do run (runAgentTurn).
 */
export function createFollowupTurnHandler(deps: FollowupTurnDeps) {
  return async (job: JobRow, pool: pg.Pool, ctx: { workerId: string }): Promise<void> => {
    const tenantId = job.organization_id;
    const leadId = job.contact_id;
    if (leadId === null) {
      throw new Error('job followup_turn sem contact_id — o CHECK da fila deveria impedir');
    }
    const payload = followupTurnPayloadSchema.parse(job.payload);

    const boundary = parseServiceBoundary(job.payload.service_boundary);
    await requireCurrentServiceBoundary(pool, boundary);
    const { rows: targetRows } = await pool.query<{ channel_session_id: string; archived_at: string | null; canal_desativado: string | null }>(
      `select c.channel_session_id, to_jsonb(cs)->>'archived_at' as archived_at, to_jsonb(cs)->'metadata'->>'disabled' as canal_desativado from conversations c
       join channel_sessions cs on cs.id=c.channel_session_id and cs.organization_id=c.organization_id
       where c.organization_id=$1 and c.id=$2 and c.contact_id=$3`,
      [tenantId, boundary!.conversation_id, leadId]);
    if (!targetRows[0]) throw new Error('conversa de origem indisponível');
    if (targetRows[0].archived_at) throw new Error('canal arquivado');
    // Canal DESATIVADO (#2329): consumir SEM ERRO, em vez de `throw`.
    //
    // `throw` mandava o job para a fila de retentativa: 5 tentativas gastas para
    // descartar uma mensagem que não pode sair, e no fim um `dead` com o aviso
    // CRÍTICO "Job descartado" na Central — UM por follow-up, sem ninguém poder
    // fazer nada (o canal continua desligado). O desfecho próprio é este: o job
    // termina `done`, com o motivo no log, sem pagar o turno de modelo nem
    // acender alerta.
    //
    // `turn_discarded` NÃO é gravado aqui, ao contrário do descarte por
    // organização parada (migration 0501): lá a reativação reenfileira porque o
    // `claim` não entrega inscrição com a org parada; com o CANAL pausado não há
    // essa barreira, e o evento enfileiraria um turno novo a cada recheck até o
    // operador religar — justamente a reação que esta issue está barrando.
    if (targetRows[0].canal_desativado === 'true') {
      deps.log?.info('followup_turn: canal desativado — turno consumido sem rodar', {
        job_id: job.id,
        tenant_id: tenantId,
        lead_id: leadId,
        motivo: 'canal_desativado',
      });
      return;
    }
    const target: ReentrySendTarget = { tenantId, leadId, conversationId: boundary!.conversation_id, channelSessionId: targetRows[0]!.channel_session_id };

    // A INSCRIÇÃO PRECISA ESTAR VIVA ANTES DE QUALQUER EFEITO. O turno já
    // enfileirado sobrevive ao fluxo: apagar o fluxo pela rota apaga as
    // inscrições (#1913) e o `cron_jobs` do adiamento para a janela continua de
    // pé, mas a checagem de atualidade só rodava no `complete` — DEPOIS do
    // envio. A mensagem de um fluxo apagado saía calada, e o job terminava
    // `done`. A MESMA régua do caminho inline (`enviarTextoFixoPendente`,
    // `lib/followup/enviar-texto-fixo.ts`): inscrição existente, no MESMO nó, e
    // em estado que anda (`active`/`waiting_reply`). Fora disso o turno termina
    // sem tocar a cadeia; o worker fecha o job como `done` no caminho normal.
    //
    // `node_id` ausente NÃO é descartado aqui de propósito: payload de fluxo
    // sem nó é defeito de programação e segue falhando alto em
    // `runFlowDrivenTurn`, como falhava.
    if (payload.followup_enrollment_id !== undefined && payload.node_id !== undefined) {
      // PESSOA NO COMANDO: a política de handoff do fluxo vale também para a
      // conversa assumida à mão, que não emite `ai.handoff_triggered`. Com
      // `pause` o passo é ADIADO e confere de novo (o mesmo `deferred` da janela
      // de envio, abaixo); cancelada, a inscrição cai no descarte logo abaixo.
      if (payload.purpose === 'send_message') {
        const agora = (deps.clock ?? ((): Date => new Date()))();
        const pessoa = await aplicarPessoaNoComandoAoTurno(
          pool,
          {
            organizationId: tenantId,
            enrollmentId: payload.followup_enrollment_id,
            nodeId: payload.node_id,
            contactId: leadId,
            passoDeTexto: payload.fixed_body !== undefined || payload.template_id !== undefined,
          },
          agora,
        );
        if (pessoa !== null) {
          withFields(deps.log, {
            job_id: job.id,
            tenant_id: tenantId,
            lead_id: leadId,
            enrollment_id: payload.followup_enrollment_id,
          }).info('turno de fluxo não fala por cima de quem assumiu a conversa', {
            inscricao: pessoa.kind,
            ...(pessoa.kind === 'adiada' ? { next_run_at: pessoa.ate.toISOString() } : {}),
          });
        }
        if (pessoa?.kind === 'adiada') {
          const complete = deps.completeFollowupTurn;
          if (!complete) {
            throw new Error(
              'passo adiado por pessoa no comando sem completeFollowupTurn — o enrollment não saberia do adiamento',
            );
          }
          await rescheduleReentry(pool, { tenantId, leadId, jobId: job.id, at: pessoa.ate, payload: job.payload });
          await complete(pool, {
            jobId: job.id,
            jobClaim: claimOfJob(job),
            organizationId: tenantId,
            enrollmentId: payload.followup_enrollment_id,
            nodeId: payload.node_id,
            result: {
              kind: 'deferred',
              until: pessoa.ate,
              reason: 'pessoa_no_comando',
              janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, tenantId, target.channelSessionId),
            },
          });
          return;
        }
      }
      const { rows: inscricaoRows } = await pool.query<{ current_node_id: string; status: string }>(
        `select current_node_id, status from followup_enrollments where organization_id = $1 and id = $2 limit 1`,
        [tenantId, payload.followup_enrollment_id],
      );
      const inscricao = inscricaoRows[0];
      const viva =
        inscricao !== undefined &&
        inscricao.current_node_id === payload.node_id &&
        (inscricao.status === 'active' || inscricao.status === 'waiting_reply');
      if (!viva) {
        withFields(deps.log, {
          job_id: job.id,
          tenant_id: tenantId,
          lead_id: leadId,
          enrollment_id: payload.followup_enrollment_id,
        }).info('turno de fluxo descartado — a inscrição não está mais viva', {
          motivo: inscricao === undefined ? 'inscricao_ausente' : 'fora_do_no_ou_encerrada',
          status: inscricao?.status ?? null,
          no_do_payload: payload.node_id,
          no_atual: inscricao?.current_node_id ?? null,
        });
        // #2262 — O DESCARTE DURANTE A PAUSA NÃO PODE SER SILÉNCIO.
        //
        // Apagada, encerrada ou em outro nó: não há nada a reenfileirar, e o
        // silêncio acima está certo. PAUSADA é o caso oposto — a inscrição
        // continua viva no MESMO nó (`paused_handoff` do handoff humano,
        // `paused_manual` da intervenção), com um consumidor de retomada em
        // `lib/followup/reactivity.ts` / `lib/followup/intervencao.ts`. Sem
        // rastro, o último evento da estadia continua sendo o `turn_enqueued`
        // deste job: na retomada o motor lê `actionEnqueued = waitElapsed &&
        // !turnoDaAcaoDescartado(...)` como "turno em voo", não enfileira nada
        // (só recheca) e a sequência fica parada no nó até o dead-man marcá-la
        // `dead` com `action_turn_never_completed` — motivo falso, porque quem
        // descartou foi a pausa.
        //
        // `turn_discarded` é o rastro que JÁ existe para isto (migration 0501,
        // mesma chave `…:descartado` que não conta como passo em
        // `fn_followup_job_current`): o motor enfileira um turno novo no
        // primeiro tick depois da retomada. Escrito aqui pelo worker — sem
        // `auth.uid()`, o gatilho `fn_followup_generation_write` deixa o
        // servidor gravar; pela sessão, um manager continuaria recusado.
        if (
          inscricao !== undefined &&
          inscricao.current_node_id === payload.node_id &&
          (inscricao.status === 'paused_handoff' || inscricao.status === 'paused_manual') &&
          payload.purpose === 'send_message'
        ) {
          await pool.query(
            `insert into followup_enrollment_events
               (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
             values ($1, $2, $3, 'turn_discarded', $4, $5)
             on conflict (enrollment_id, idempotency_key) where idempotency_key is not null do nothing`,
            [
              tenantId,
              payload.followup_enrollment_id,
              payload.node_id,
              { job_id: job.id, motivo: 'inscricao_pausada' },
              `${typeof job.payload.source_step_key === 'string' && job.payload.source_step_key !== ''
                ? job.payload.source_step_key
                : job.id}:descartado`,
            ],
          );
        }
        return;
      }
    }

    const clock = deps.clock ?? ((): Date => new Date());

    // #490 — a janela PRÓPRIA vale só para envio proativo dirigido por fluxo.
    // `classify` e `plan_timing` não falam com o cliente e podem rodar a qualquer
    // hora. Retornos prometidos via `schedule_followup` continuam fora deste
    // recorte: eles não têm enrollment/agent pinado, e a issue deixou essa regra
    // explicitamente em aberto para uma decisão separada.
    if (payload.followup_enrollment_id !== undefined && payload.purpose === 'send_message') {
      const followup = await followupPublicadoDoEnrollment(
        pool,
        tenantId,
        payload.followup_enrollment_id,
      );
      const sendWindow =
        typeof followup === 'object' && followup !== null
          ? (followup as { send_window?: unknown }).send_window
          : null;
      if (sendWindow !== null && sendWindow !== undefined) {
        const runLog = withFields(deps.log, {
          job_id: job.id,
          tenant_id: tenantId,
          lead_id: leadId,
          enrollment_id: payload.followup_enrollment_id,
        });
        const agora = clock();
        const fuso = await fusoDaOrganizacao(pool, tenantId, runLog);
        const proximaAbertura = proximaAberturaDoFollowup(followup, fuso, agora);
        if (proximaAbertura !== null) {
          const complete = deps.completeFollowupTurn;
          if (!complete || payload.node_id === undefined) {
            throw new Error(
              'follow-up adiado pela janela própria sem completeFollowupTurn/node_id — o enrollment não saberia do adiamento',
            );
          }
          await rescheduleReentry(pool, {
            tenantId,
            leadId,
            jobId: job.id,
            at: proximaAbertura,
            payload: job.payload,
          });
          runLog.info('follow-up adiado pela janela própria do agente', {
            next_run_at: proximaAbertura.toISOString(),
            timezone: fuso,
          });
          // O adiamento VOLTA para o enrollment, como o da janela anti-ban em
          // `runFlowDrivenTurn`. Sem isto o motor lê a espera como worker morto:
          // o dead-man da ação esgota ~11h e marca `dead` um enrollment cujo
          // envio ia sair na abertura — e o padrão desta faixa (sexta 18h →
          // segunda 9h) já espera 63h.
          await complete(pool, {
            jobId: job.id,
            jobClaim: claimOfJob(job),
            organizationId: tenantId,
            enrollmentId: payload.followup_enrollment_id,
            nodeId: payload.node_id,
            result: {
              kind: 'deferred',
              until: proximaAbertura,
              reason: 'followup_send_window',
              janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, tenantId, target.channelSessionId),
            },
          });
          return;
        }
      }
    }

    // Onda 5 (Task 5.1): turno DIRIGIDO POR FLUXO — guard exclusivo, nunca cai nos
    // caminhos legados abaixo (F3-03/F3-04 seguem intocados quando o campo falta).
    if (payload.followup_enrollment_id !== undefined) {
      try {
        await runFlowDrivenTurn(deps, job, pool, ctx, clock, target, {
          enrollmentId: payload.followup_enrollment_id,
          nodeId: payload.node_id,
          purpose: payload.purpose,
          promptHint: payload.prompt_hint,
          fixedBody: payload.fixed_body,
          fixedVariacoes: payload.fixed_variacoes,
          fixedMediaUrl: payload.fixed_media_url,
          fixedMediaStoragePath: payload.fixed_media_storage_path,
          fixedEnviarComo: payload.fixed_enviar_como,
          templateId: payload.template_id,
          templateValues: payload.template_values,
          fallbackTemplateId: payload.fallback_template_id,
          voltaIndex: payload.volta_index,
          voltaTotal: payload.volta_total,
          classes: payload.classes,
          hint: payload.hint,
          waits: payload.waits,
        });
      } catch (err) {
        // A organização parou com este turno JÁ rodando: a suspensão só descarta o
        // `pending`, e o envio foi barrado aqui. O erro segue para a fila cancelar o
        // job (`terminal`), mas antes o motor precisa saber que o turno saiu sem
        // enviar — senão a reativação lê o cancelamento como worker morto e o
        // dead-man mata a inscrição com `action_turn_never_completed`.
        if (err instanceof OrgNaoOperanteError && payload.purpose === 'send_message') {
          await pool.query('select public.fn_followup_turno_descartado($1, $2)', [tenantId, job.id]);
        }
        throw err;
      }
      return;
    }

    // Retomar ao devolver: continua o que a equipe começou. Caminho próprio
    // porque a abertura de follow-up ("NÃO houve nova mensagem dele desde
    // então", o bloco temporal) contaria ao modelo uma história errada.
    if (payload.mode === 'retomada') {
      await runRetomadaAoDevolver(deps, job, pool, ctx, target);
      return;
    }

    // F3-04: caminho determinístico ($0) — envia o template versionado direto pela
    // cadeia de guardrails, sem chamar o modelo. É um CAMINHO ADICIONAL: o run do
    // agente (abaixo) segue intocado quando o modo não é 'template'.
    if (payload.mode === 'template') {
      await runDeterministicReentry(deps, job, pool, ctx, clock, {
        tenantId,
        leadId,
        channelSessionId: target.channelSessionId,
        conversationId: target.conversationId,
      });
      return;
    }

    await runAgentTurn(deps, job, pool, ctx, {
      channelSessionId: target.channelSessionId,
      conversationId: target.conversationId,
      buildOpening: ({ previous, leadState, context, notesIndexBlock, projeta }) => {
        const temporalBlock = buildTemporalBlock({
          now: clock(),
          reason: payload.reason,
          promise: payload.promise,
          promisedAt: payload.promised_at,
          lastInbound: lastInboundOf(context),
        });
        return buildFollowupOpeningMessage(temporalBlock, previous, leadState, context, notesIndexBlock, projeta);
      },
    });
  };
}

/**
 * O que aconteceu com um envio sem LLM. `deferred` carrega o INSTANTE porque
 * quem recebe precisa dele: sem a data, "adiado" e "some" são a mesma coisa
 * para o enrollment.
 *
 * A PAUSA NO MEIO DO PASSO (#6130) NÃO É UM QUARTO ESTADO. O envio que para no
 * meio volta como `deferred` com a MESMA `reason` do portão do começo do passo
 * (`pessoa_no_comando`); o que não cabe nele — a bolha interrompida e o fato de o
 * job adiado ser o MESMO, e não um de id novo — sai por `aoPararNoMeio`, fora do
 * tipo. Assim a cerca de desfecho terminal continua valendo: três estados, nenhum
 * deles novo, e o `complete()` do enrollment nunca recebe um quarto valor.
 */
// `reason` do `skipped` só quando a causa tem frase própria; sem ela, vale o texto genérico.
type EnvioFixoDesfecho =
  | { kind: "sent" }
  | { kind: "deferred"; until: Date; reason: string; janelaRegulatoria: boolean }
  | { kind: "skipped"; reason?: string };

/** Quantas mensagens do fim da conversa o turno de retomada lê para achar as falas da equipe. */
const FALAS_DA_EQUIPE_LIDAS = 8;

/**
 * Abertura do turno de RETOMADA (retomar ao devolver): a equipe atendeu, a
 * última fala é dela, e o atendimento voltou ao agente. As falas vão na
 * íntegra porque é delas que o agente continua (o orçamento que a pessoa
 * mandou, a condição que ela ofereceu) — o resumo do checkpoint conta o que foi
 * decidido, não o que foi dito. Exportada PURA para teste, como as irmãs.
 */
export function buildRetomadaOpeningMessage(
  falasDaEquipe: readonly string[],
  previous: LeadCheckpointRow | null,
  leadState: LeadStateRow | null,
  context: LeadContext,
  notesIndexBlock: string,
  projeta = false,
): string {
  const falas = falasDaEquipe
    .map((t) => t.trim())
    .filter((t) => t !== '')
    .map((t) => `- "${t}"`);
  return [
    'Retomada após atendimento da equipe: uma pessoa da equipe atendeu este cliente e acabou de devolver o atendimento a você.',
    'A última mensagem da conversa é da equipe — o cliente ainda NÃO respondeu a ela.',
    '',
    '## O que a equipe acabou de enviar ao cliente',
    ...(falas.length > 0 ? falas : ['(a equipe enviou um arquivo ou mídia sem texto — veja no histórico)']),
    '',
    ...ritualBlocks(previous, leadState, context, notesIndexBlock, projeta),
    '',
    'Continue o atendimento a partir do que a equipe enviou, seguindo as suas instruções (por exemplo: confirmar',
    'se o cliente recebeu e conduzir ao próximo passo). NÃO repita o que a equipe já disse e não se apresente de novo.',
    'Responda usando a tool send_message — NUNCA escreva a resposta como texto direto',
    '(texto fora de tool é descartado pelo runtime). Use get_lead_context se precisar reler o contexto.',
    'Houve avanço REAL no funil neste turno? Marque-o com update_lead_state (só o próximo estágio válido).',
    'Aprendeu algo durável sobre o lead? Salve com save_lead_note (a headline entra no índice de memória).',
  ].join('\n');
}

/**
 * Turno de RETOMADA. O consumidor do evento já decidiu enfileirar, mas entre a
 * decisão e este instante o mundo pode ter andado — e falar por cima seria o
 * defeito que a opção existe para evitar. Então confere DE NOVO, com a mesma
 * régua (`lib/escalacao/fala-da-equipe.ts`):
 *
 *   - a última fala ainda é da equipe? Se o cliente escreveu, o turno de
 *     resposta normal responde; se a IA ou um fluxo já falou, não há o que
 *     retomar. Nos dois casos, no-op sem gastar modelo;
 *   - nasceu um follow-up vivo para o contato? Uma voz só: ele fala.
 *
 * O resto dos portões é do núcleo (`runAgentTurn`) e da cadeia de envio:
 * passagem para humano/`force_human`, elegibilidade, janela anti-ban e o veto
 * do before-send (bloqueio, opt-out). A fronteira de atendimento já foi
 * conferida no topo do handler.
 */
async function runRetomadaAoDevolver(
  deps: FollowupTurnDeps,
  job: JobRow,
  pool: pg.Pool,
  ctx: { workerId: string },
  target: ReentrySendTarget,
): Promise<void> {
  const runLog = withFields(deps.log, { job_id: job.id, tenant_id: target.tenantId, lead_id: target.leadId });
  const { rows } = await pool.query<{
    direction: string;
    sent_via: string | null;
    type: string;
    body: string | null;
    media_url: string | null;
    media_storage_path: string | null;
    media_derived_text: string | null;
  }>(
    `select direction, sent_via, type, body, media_url, media_storage_path, media_derived_text, metadata
       from messages
      where organization_id = $1 and conversation_id = $2
        and coalesce(metadata->>'dispatch_mode', '') <> 'institutional'
        -- Reação e aviso de sistema não são fala (#6303): a régua do rodízio, a
        -- mesma que \`ultimaMensagem\` usa ao enfileirar este turno.
        and type <> all($4::text[])
      order by coalesce(sent_at, created_at) desc, created_at desc, id desc
      limit $3`,
    [target.tenantId, target.conversationId, FALAS_DA_EQUIPE_LIDAS, [...TIPOS_QUE_NAO_SAO_FALA]],
  );
  if (!ultimaFalaEDaEquipe(rows[0])) {
    runLog.info('retomada no-op — a última fala já não é da equipe', {
      ultima_direcao: rows[0]?.direction ?? null,
      ultimo_envio: rows[0]?.sent_via ?? null,
    });
    return;
  }
  const { rows: vivos } = await pool.query<{ id: string }>(
    `select id from followup_enrollments
      where organization_id = $1 and contact_id = $2
        and status in ('active','waiting_reply','paused_handoff','paused_manual')
      limit 1`,
    [target.tenantId, target.leadId],
  );
  if (vivos.length > 0) {
    runLog.info('retomada no-op — há follow-up vivo para o contato (uma voz só)', {
      enrollment_id: vivos[0]!.id,
    });
    return;
  }
  const falas = falasDaEquipeNoFim(rows).map((m) => corpoDaMensagem(m));
  await runAgentTurn(deps, job, pool, ctx, {
    channelSessionId: target.channelSessionId,
    conversationId: target.conversationId,
    buildOpening: ({ previous, leadState, context, notesIndexBlock, projeta }) =>
      buildRetomadaOpeningMessage(falas, previous, leadState, context, notesIndexBlock, projeta),
  });
}

interface ReentrySendTarget {
  tenantId: string;
  leadId: string;
  channelSessionId: string;
  conversationId: string;
}

/**
 * Onda 5 (Task 5.1) — turno dirigido por fluxo (`payload.followup_enrollment_id`
 * presente). Roteia pelos 3 `purpose` que `lib/followup/node-handlers.ts` pode
 * pedir; ao terminar, chama `deps.completeFollowupTurn` (injetado — a ponte de
 * verdade vive em `lib/followup/turn-bridge.ts`, que este arquivo NUNCA importa:
 * agent-engine não conhece followup/*, só o callback).
 */
async function runFlowDrivenTurn(
  deps: FollowupTurnDeps,
  job: JobRow,
  pool: pg.Pool,
  ctx: { workerId: string },
  clock: () => Date,
  target: ReentrySendTarget,
  input: {
    enrollmentId: string;
    nodeId: string | undefined;
    purpose: 'send_message' | 'classify' | 'plan_timing' | undefined;
    promptHint: string | undefined;
    fixedBody: string | undefined;
    /** #4429 — as redações do MESMO passo, na ordem da vez (a preferida primeiro). */
    fixedVariacoes: string[] | undefined;
    /** #2734 — mídia opcional (imagem, vídeo, áudio ou documento) do passo `action`/`text`. */
    fixedMediaUrl: string | undefined;
    /** #5277 (item 1) — o arquivo do passo subido pela tela, assinado na hora do envio. */
    fixedMediaStoragePath: string | undefined;
    /** Figurinha / nota de vídeo — COMO o anexo do passo aparece no WhatsApp. */
    fixedEnviarComo?: EnviarComo | undefined;
    templateId: string | undefined;
    templateValues: VariaveisDoModelo | undefined;
    fallbackTemplateId: string | undefined;
    voltaIndex: number | undefined;
    voltaTotal: number | undefined;
    classes: string[] | undefined;
    hint: string | undefined;
    waits: EsperaParaPlanejar[] | undefined;
  },
): Promise<void> {
  if (input.nodeId === undefined || input.purpose === undefined) {
    throw new Error('followup_turn dirigido por fluxo sem node_id/purpose no payload — payload do engine incompleto');
  }
  const complete = deps.completeFollowupTurn;
  if (!complete) {
    throw new Error(
      'followup_turn dirigido por fluxo sem completeFollowupTurn nos deps do handler — a ponte não foi injetada na wiring (workers/agent-worker/main.ts)',
    );
  }
  const { enrollmentId, nodeId } = input;
  const runLog = withFields(deps.log, { job_id: job.id, tenant_id: target.tenantId, lead_id: target.leadId, enrollment_id: enrollmentId });

  if (input.purpose === 'send_message') {
    // #3813 — O PULO PELA AGENDA ACONTECE ANTES DE QUALQUER GASTO, E TEM NOME.
    //
    // A escolha do FLUXO (`quando_ha_compromisso` na configuração publicada do
    // follow-up) vale aqui como vale no caminho inline (`enviar-texto-fixo.ts`).
    // Sem esta leitura o worker `pg` seguia no padrão `adiar` e um fluxo em
    // `nao_enviar` nunca pulava — e, quando pulasse pela guarda do envio, o
    // `AgendaPuladoError` subia como falha do run (o passo não tem desfecho).
    //
    // A leitura da proteção só é paga pela escolha que pode pular: em `adiar`
    // (padrão) e em `enviar` esta decisão NUNCA é `pular`, então o caminho de
    // hoje — inclusive o adiamento, que continua acontecendo na guarda do envio
    // e re-agendando o job — não muda nem custa uma consulta a mais.
    const escolhaDaAgenda = await escolhaDoFluxoPg(pool, target.tenantId, enrollmentId);
    if (escolhaDaAgenda === 'nao_enviar') {
      const decisaoDaAgenda = decidirNoEnvio(
        await protecaoAgendaPg(pool, target.tenantId, target.leadId, clock()),
        escolhaDaAgenda,
      );
      if (decisaoDaAgenda.acao === 'pular') {
        runLog.info('passo do fluxo pulado — o contato tem horário marcado', {
          motivo: MOTIVO_DO_PULO,
          appointment_id: decisaoDaAgenda.appointment_id,
          node_id: nodeId,
        });
        // O desfecho NOMEADO do pulo: o mesmo canal dos outros pulos deste
        // arquivo (mídia recusada, modelo que não pode sair) — um `skipped`
        // com o motivo, nunca um envio que não aconteceu em silêncio.
        await complete(pool, {
          jobId: job.id,
          jobClaim: claimOfJob(job),
          organizationId: target.tenantId,
          enrollmentId,
          nodeId,
          result: { kind: 'skipped', reason: MOTIVO_DO_PULO },
        });
        return;
      }
    }
    let passo = await resolveFlowSendBody(
      pool,
      target.tenantId,
      target.channelSessionId,
      target.leadId,
      input,
      deps.assinadorDeMidiaDaResposta ?? assinadorDoStorage,
    );
    // O PLANO B DA MENSAGEM POR IA. Com a janela de 24 h fechada, o canal recusa
    // qualquer texto livre — o da IA inclusive —, e o passo terminava sem mandar
    // nada. A tela prometia "se a IA não conseguir escrever, mandar este modelo"
    // e o campo era gravado, validado e nunca lido. Só vale para modelo APROVADO
    // do canal: um texto de `message_templates` seria recusado pela mesma janela,
    // então nesse caso o turno segue para a IA como sempre seguiu.
    if (
      passo === null &&
      input.fallbackTemplateId !== undefined &&
      (await janelaFechada(pool, target, clock()))
    ) {
      // O plano B não tem mapa de variáveis: modelo com `{{1}}` segue recusado aqui.
      passo = await resolveModeloAprovado(pool, target.tenantId, target.channelSessionId, input.fallbackTemplateId, {
        contactId: target.leadId,
        variaveis: undefined,
      });
    }
    // #4835 — O GANHO, MEDIDO: cada linha destas é um modelo pago que não saiu.
    const registrarModeloDispensado = (motivo: 'texto_livre' | 'dispensar' | 'janela_aberta'): Promise<void> =>
      pool
        .query(
          `insert into followup_enrollment_events
             (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
           values ($1, $2, $3, 'modelo_pago_dispensado', $4, $5)
           on conflict (enrollment_id, idempotency_key) where idempotency_key is not null do nothing`,
          [
            target.tenantId,
            enrollmentId,
            nodeId,
            { job_id: job.id, motivo, no_do_payload: nodeId, tem_texto_livre: motivo !== 'dispensar' },
            `${job.id}:modelo_pago_dispensado`,
          ],
        )
        .then(
          () => undefined,
          (err: unknown) => {
            // Instrumentação nunca derruba o envio (nem o pulo).
            runLog.warn('registro do modelo dispensado não entrou', {
              error: err instanceof Error ? err.message.slice(0, 160) : 'erro desconhecido',
            });
          },
        );
    // A VOLTA DA CARÊNCIA NO PLANO B DA IA: o cliente escreveu, a janela abriu,
    // e o bloco acima já não troca a IA pelo modelo — o gancho abaixo nem é
    // alcançado. A economia aconteceu aqui, e sem este registro ela não entra
    // na contagem de `modelo_pago_dispensado`.
    if (
      passo === null &&
      input.fallbackTemplateId !== undefined &&
      input.templateId === undefined &&
      jaEsperouPelaCarencia(job.payload)
    ) {
      await registrarModeloDispensado('texto_livre');
    }
    // #4835 — A CARÊNCIA ANTES DO MODELO PAGO, e a reconferência da janela no
    // instante de gastar. Aqui é o ÚLTIMO ponto antes de reservar o modelo: o
    // passo já foi resolvido (é modelo aprovado de verdade, não texto de
    // `message_templates`), e nada foi enviado nem cobrado ainda.
    //
    // O lead que chega por integração com a janela fechada só pode receber
    // modelo — e o cliente costuma escrever nos primeiros segundos, quando a
    // janela abriria de graça. No webhook de captação o primeiro tick roda
    // dentro do POST e o claim vem ~2–4 s depois; sem esta carência, a
    // conferência que já existia (`janelaFechada`, acima) chega tarde.
    if (passo !== null && passo.tipo === 'modelo_aprovado') {
      // O corpo renderizado e o nome do modelo ficam à mão: a decisão de hoje
      // pode transformar este passo em texto livre, e o texto é exatamente o que
      // o modelo diria (o mesmo que os gates de conteúdo avaliam).
      const corpoDoModelo = passo.body;
      const nomeDoModelo = passo.modelo.name;
      const podeDegradarParaTextoLivre = corpoDoModelo.trim().length > 0 && passo.modelo.podeVirarTexto;
      const decisaoDoModelo = decidirAntesDoModeloPago({
        passoEhModeloPago: true,
        // A reserva da IA tem texto livre no lugar; o passo de modelo puro, não.
        temTextoLivreNoLugar: input.fallbackTemplateId !== undefined && input.templateId === undefined,
        podeDegradarParaTextoLivre,
        carenciaMs: carenciaDoAmbiente(deps.knobs.carenciaDoModeloMs),
        janela: await lerJanelaDaConversa(pool, {
          organizationId: target.tenantId,
          conversationId: target.conversationId,
          agora: clock(),
        }),
        jaEsperou: jaEsperouPelaCarencia(job.payload),
        agora: clock(),
      });
      if (decisaoDoModelo.acao === 'esperar') {
        const reenfileirado = await rescheduleJob(pool, job.id, ctx.workerId, {
          delayMs: decisaoDoModelo.esperaMs,
          reason: 'carência antes do modelo pago: esperando o cliente escrever',
          acquiredAt: carimboExigido(claimOfJob(job)),
          payloadPatch: rastroDaCarencia({
            esperaMs: decisaoDoModelo.esperaMs,
            agora: clock(),
          }),
        });
        // Lease perdido (reaper/re-claim) → o job já tem dono: não loga espera
        // que não houve, e não deixa o turno seguir para o envio.
        runLog.info('modelo pago adiado pela carência — o cliente pode escrever antes', {
          espera_ms: decisaoDoModelo.esperaMs,
          volta_em: decisaoDoModelo.ate.toISOString(),
          reenfileirado: reenfileirado !== null,
          node_id: nodeId,
        });
        throw new JobSettledError('carência antes do modelo pago — job devolvido à fila');
      }
      if (decisaoDoModelo.acao === 'texto_do_modelo') {
        // #4835, item 4 — A JANELA JÁ ESTAVA ABERTA: o modelo aprovado seria
        // cobrado para dizer exatamente o que o texto livre do próprio passo diz.
        // O passo NÃO é pulado (o cliente não pode ficar sem a mensagem): ele
        // deixa de ser modelo e vira o texto do corpo renderizado, que segue
        // pelo envio fixo logo abaixo, com os mesmos gates de conteúdo. É UM
        // envio — nunca o texto e o modelo.
        await registrarModeloDispensado('janela_aberta');
        runLog.info('modelo pago dispensado — a janela já estava aberta; o corpo do modelo sai como texto livre', {
          node_id: nodeId,
          modelo: nomeDoModelo,
        });
        passo = { tipo: 'texto', body: corpoDoModelo };
      }
      if (decisaoDoModelo.acao === 'texto_livre' || decisaoDoModelo.acao === 'dispensar') {
        // O GANHO, MEDIDO: cada linha destas é um modelo pago que não saiu. É o
        // número que responde "quanto a reconferência economizou" depois.
        await registrarModeloDispensado(decisaoDoModelo.acao);
        if (decisaoDoModelo.acao === 'texto_livre') {
          // A janela abriu: o texto livre é o do turno de IA, que roda logo
          // abaixo. Nada de modelo pago — e nada de pular o passo.
          runLog.info('modelo pago dispensado — a janela abriu na carência; o turno responde em texto livre', {
            node_id: nodeId,
          });
          passo = null;
        } else {
          runLog.info('passo do fluxo pulado — o cliente escreveu na carência', {
            motivo: MOTIVO_DO_MODELO_DISPENSADO,
            node_id: nodeId,
          });
          await complete(pool, {
            jobId: job.id,
            jobClaim: claimOfJob(job),
            organizationId: target.tenantId,
            enrollmentId,
            nodeId,
            result: { kind: 'skipped', reason: MOTIVO_DO_MODELO_DISPENSADO },
          });
          return;
        }
      }
    }
    if (passo !== null && passo.tipo === 'recusado') {
      runLog.info('passo do fluxo pulado — o modelo não pode sair', { motivo: passo.motivo });
      await complete(pool, { jobId: job.id, jobClaim: claimOfJob(job), organizationId: target.tenantId, enrollmentId, nodeId, result: { kind: 'skipped', reason: passo.motivo } });
      return;
    }
    if (passo !== null) {
      // #2734 — CANAL OFICIAL, JANELA FECHADA: mídia com legenda é mensagem LIVRE e
      // não sai fora da janela de 24 h, e o texto NÃO sai sozinho no lugar dela — o
      // cliente receberia a legenda de uma imagem que não veio. `janelaFechada` é a
      // MESMA régua que o plano B por modelo aprovado consulta logo acima. Só o passo
      // COM mídia passa por aqui: o texto puro segue com o contrato de antes.
      if (passo.tipo === 'texto' && passo.midias !== undefined && (await janelaFechada(pool, target, clock()))) {
        runLog.info('passo do fluxo pulado — mídia fora da janela de 24 h', {
          media_url: passo.midias[0]?.url,
          midias: passo.midias.length,
        });
        await complete(pool, {
          jobId: job.id,
          jobClaim: claimOfJob(job),
          organizationId: target.tenantId,
          enrollmentId,
          nodeId,
          result: {
            kind: 'skipped',
            reason: 'A janela de 24 horas deste canal está fechada: fora dela só um modelo aprovado pode sair, e mídia com legenda é mensagem livre. A mídia não foi enviada, e o texto não saiu sozinho.',
          },
        });
        return;
      }
      // Texto do operador: sem camada semântica (ver o cabeçalho de sendFixedOutbound).
      /**
       * #6130 — A BOLHA INTERROMPIDA NÃO VIRA UM QUARTO DESFECHO.
       *
       * O envio que para no meio devolve `deferred` (o estado que já existe) e
       * registra AQUI a bolha em que parou: é o que a leitura do ramo precisa
       * para reagendar o MESMO job e logar quantas saíram. A caixa (e não um
       * `let` solto) é de propósito: `let` atribuído só dentro do `send` da
       * cadeia é estreitado para `null` pelo TypeScript, e o `!== null` vira
       * `never` — o erro que aparece como "property does not exist on type never".
       */
      const paradaDoPasso: { atual: { until: Date; bolhasEnviadas: number } | null } = { atual: null };
      const lerParadaDoPasso = (): { until: Date; bolhasEnviadas: number } | null => paradaDoPasso.atual;
      let desfecho: EnvioFixoDesfecho;
      try {
        desfecho = await sendFixedOutbound(
          deps, job, pool, ctx, clock, target, passo.body, false,
          // #4835 — o modelo sai SEM `podeVirarTexto`: esse campo é régua interna da
          // decisão de degradar, e não pode vazar para o que o canal recebe.
          passo.tipo === 'modelo_aprovado' ? { name: passo.modelo.name, language: passo.modelo.language, values: passo.modelo.values } : undefined,
          passo.tipo === 'texto' ? passo.midias : undefined,
          // #4429, segunda metade — as OUTRAS redações do passo. `undefined` no
          // passo de uma redação só: o envio segue sem escolha, como antes.
          passo.tipo === 'texto' ? passo.variacoes : undefined,
          passo.tipo === 'texto' && passo.textoAntesDoAudio === true,
          (pausa) => {
            paradaDoPasso.atual = pausa;
          },
        );
      } catch (err) {
        // #3813 — CORRIDA: o compromisso nasceu entre a leitura acima e o
        // envio, e a guarda do envio (`sendTurnMessage`) pulou por `nao_enviar`.
        // O desfecho continua sendo o PULO NOMEADO — o erro do pulo não vira
        // falha de job (o dead-man leria worker morto onde houve decisão).
        if (!(err instanceof AgendaPuladoError)) throw err;
        runLog.info('passo do fluxo pulado na guarda do envio — o contato tem horário marcado', {
          motivo: MOTIVO_DO_PULO,
          appointment_id: err.protection.appointment_id,
          node_id: nodeId,
        });
        await complete(pool, {
          jobId: job.id,
          jobClaim: claimOfJob(job),
          organizationId: target.tenantId,
          enrollmentId,
          nodeId,
          result: { kind: 'skipped', reason: MOTIVO_DO_PULO },
        });
        return;
      }
      // TODO OS TRÊS DESFECHOS VOLTAM PARA O ENROLLMENT. O adiado era o que não
      // voltava, e o silêncio dele custava o enrollment inteiro: o motor ficava
      // rechecando um turno que ninguém ia fechar e, esgotado o orçamento do
      // dead-man (~11h), marcava `dead` com `action_turn_never_completed` — um
      // motivo falso, porque o worker estava vivo e o envio só esperava a
      // janela abrir. Uma noite de sábado com domingo fechado (33h) já passava
      // do orçamento na `main`; a faixa de envio por agente chega a 159h.
      const pausaDoPasso = lerParadaDoPasso();
      if (desfecho.kind === 'sent') {
        await complete(pool, { jobId:job.id,jobClaim:claimOfJob(job), organizationId: target.tenantId, enrollmentId, nodeId, result: { kind: 'sent' } });
      } else if (desfecho.kind === 'skipped') {
        await complete(pool,{jobId:job.id,jobClaim:claimOfJob(job),organizationId:target.tenantId,enrollmentId,nodeId,result:{kind:'skipped',reason:desfecho.reason ?? 'O envio foi recusado pelas regras do atendimento.'}});
      } else if (pausaDoPasso !== null) {
        // #6130 — A PAUSA NO MEIO DO PASSO: o que já saiu fica, o resto NÃO sai.
        //
        // Três escolhas, e cada uma fecha um jeito de o defeito voltar:
        //
        // 1. `deferred` para o ENROLLMENT, com a mesma `reason` do portão do
        //    começo (`pessoa_no_comando`): o passo não avança, `steps_taken` não
        //    sobe, `next_eval_at` vai para a reconferência e o evento
        //    `action_deferred` é prova de vida do dead-man. `skipped` CANCELARIA
        //    a inscrição — pausa não é recusa do fluxo. O desfecho continua sendo
        //    um dos TRÊS do tipo: a pausa lê a mesma régua do portão, e a cerca
        //    de desfecho terminal não abre exceção.
        // 2. `rescheduleJob`, e não `rescheduleReentry`: o job adiado é o MESMO,
        //    sem gastar tentativa. O cron de reagendamento criaria um job de id
        //    novo, e a identidade do ledger é `(job_id, seq)` — a bolha 1 seria
        //    reenviada ao cliente na retomada, que é o defeito oposto.
        // 3. `JobSettledError`: o job já saiu de 'running' por decisão do run, e
        //    o worker não deve concluí-lo nem re-tentá-lo (mesmo contrato de
        //    `devolverJobPeloTetoDoDia`).
        const agora = clock();
        await complete(pool,{jobId:job.id,jobClaim:claimOfJob(job),organizationId:target.tenantId,enrollmentId,nodeId,result:{kind:'deferred',until:pausaDoPasso.until,reason:'pessoa_no_comando',janelaRegulatoria:false}});
        const reenfileirado = await rescheduleJob(pool, job.id, ctx.workerId, {
          delayMs: Math.max(pausaDoPasso.until.getTime() - agora.getTime(), 1_000),
          reason: 'pausa da IA no meio do passo — as bolhas restantes esperam a reconferência',
          acquiredAt: carimboExigido(claimOfJob(job)),
        });
        runLog.info('passo do fluxo adiado no meio — as bolhas restantes não saem enquanto a IA estiver pausada', {
          bolhas_enviadas: pausaDoPasso.bolhasEnviadas,
          reconferir_em: pausaDoPasso.until.toISOString(),
          reenfileirado: reenfileirado !== null,
          node_id: nodeId,
        });
        throw new JobSettledError('pausa da IA no meio do passo — job adiado, sem retentativa');
      } else {
        await complete(pool,{jobId:job.id,jobClaim:claimOfJob(job),organizationId:target.tenantId,enrollmentId,nodeId,result:{kind:'deferred',until:desfecho.until,reason:desfecho.reason,janelaRegulatoria:desfecho.janelaRegulatoria}});
      }
      return;
    }
    // #3103 — A JANELA ANTI-BAN DO CANAL, ANTES DO TURNO DA IA. `runAgentTurn`
    // também adia fora da janela, mas só reagenda o job e lança
    // `JobSettledError`: o enrollment não fica sabendo, o motor lê a espera
    // como worker morto e o dead-man (~11h) mata a inscrição com
    // `action_turn_never_completed` antes da abertura. Medido em produção:
    // passo de IA enfileirado 21h com janela 9h–18h morria às 8h30. O adiamento
    // volta para o enrollment como o do texto fixo acima e o da janela própria.
    const aberturaAntiBan = await aberturaDaJanelaDeDisparo(pool, target, clock(), runLog);
    if (aberturaAntiBan !== null) {
      await rescheduleReentry(pool, {
        tenantId: target.tenantId,
        leadId: target.leadId,
        jobId: job.id,
        at: aberturaAntiBan,
        payload: job.payload,
      });
      runLog.info('passo de IA do fluxo adiado pela janela anti-ban de envio', {
        next_run_at: aberturaAntiBan.toISOString(),
      });
      await complete(pool, {
        jobId: job.id,
        jobClaim: claimOfJob(job),
        organizationId: target.tenantId,
        enrollmentId,
        nodeId,
        result: {
          kind: 'deferred',
          until: aberturaAntiBan,
          reason: 'outside_window',
          janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, target.tenantId, target.channelSessionId),
        },
      });
      return;
    }
    // O card do negócio entra no turno (ver `negocio-do-followup.ts`). Lido
    // ANTES do turno porque `buildOpening` é síncrono; falha vira bloco vazio.
    const negocioBlock = await carregarBlocoDoNegocio(pool, target.tenantId, target.leadId, runLog);
    await runAgentTurn(deps, job, pool, ctx, {
      channelSessionId: target.channelSessionId,
      conversationId: target.conversationId,
      historicoDoFollowup: {
        jobId: job.id,
        async registrar(fase, candidata) {
          try {
            await pool.query("select public.fn_followup_registrar_envio($1,$2,$3,$4,$5)", [
              job.organization_id,
              job.id,
              fase === "gerada" ? "followup_message_generated" : "followup_send_partial",
              `${job.id}:${job.attempts}:${candidata}`,
              { candidata },
            ]);
          } catch {
            runLog.warn("falha ao registrar a etapa de envio no dossiê", { fase });
          }
        },
      },
      buildOpening: ({ previous, leadState, context, notesIndexBlock, projeta }) => {
        const temporalBlock = buildTemporalBlock({ now: clock(), lastInbound: lastInboundOf(context) });
        return buildFlowStepOpeningMessage(
          temporalBlock,
          ritualBlocks(previous, leadState, context, notesIndexBlock, projeta),
          negocioBlock,
          input.promptHint,
        );
      },
    });
    const result = await resultadoDoEnvioDoFollowup(pool,job.organization_id,job.id);
    await complete(pool, { jobId:job.id,jobClaim:claimOfJob(job), organizationId: target.tenantId, enrollmentId, nodeId, result });
    return;
  }

  if (input.purpose === 'classify') {
    const classes = input.classes ?? [];
    const fuso = await fusoDaOrganizacao(pool, target.tenantId, runLog);
    const context = await getLeadContext(pool, deps.crmCfg, { tenantId: target.tenantId, leadId: target.leadId, fuso }, {
      historyLimit: deps.knobs.historyLimit,
      maxTokens: deps.knobs.maxContextTokens,
    });
    if (!context.ok) {
      throw new Error(`turno de classificação do fluxo falhou em get_lead_context (${context.error.code})`);
    }
    const envioFechadoEm = await envioDoFluxoFechadoEm(pool, target.tenantId, enrollmentId);
    // Sem envio do fluxo antes deste nó, vale a regra de antes: a última inbound
    // que ninguém respondeu ainda.
    const resposta =
      envioFechadoEm === null
        ? lastInboundSinceLastOutbound(context.context)
        : respostaAoEnvioDoFluxo(context.context, envioFechadoEm);
    if (resposta === null) {
      // O lead ainda não respondeu ao envio do fluxo: não há o que classificar
      // AGORA, e isso não é "sem resposta". O turno não conclui o passo — o
      // enrollment segue em `waiting_reply` com a carência inteira; só deixa o
      // rastro da espera no dossiê. Quem decide daqui é o motor: a resposta que
      // chegar acorda o nó (reactivity → novo turno de classify) e a carência
      // vencida roteia `no_reply` sem LLM (`case "ai_classify"` em
      // lib/followup/node-handlers.ts). Concluir aqui com `no_reply` avançava o
      // fluxo segundos depois do envio.
      runLog.info('classificação adiada — o lead ainda não respondeu; o nó segue esperando a resposta ou a carência', {
        node_id: nodeId,
      });
      await complete(pool, { jobId: job.id, jobClaim: claimOfJob(job), organizationId: target.tenantId, enrollmentId, nodeId, result: { kind: 'awaiting_reply' } });
      return;
    }
    // O Jev lê a MESMA resposta, ao mesmo tempo, e só observa: a saída que move
    // o fluxo é sempre a da IA de sempre, e ninguém espera por ele. Vai só o que
    // o cliente digitou — resposta em mídia (transcrição, texto lido) não sai.
    const conversaDaResposta = context.context.conversation_id;
    const jev = consultarJevNoFollowup(
      pool,
      {
        organizationId: target.tenantId,
        contactId: target.leadId,
        jobId: job.id,
        conversationId: conversaDaResposta,
        mensagem: textoDoClienteNaUltimaMensagem([resposta]),
        classes,
        ...(input.hint !== undefined ? { dica: input.hint } : {}),
        idDaMensagem: () => idDaResposta(pool, target.tenantId, conversaDaResposta, resposta),
      },
      deps.jev,
    );
    const cls = await classifyFollowupReply(
      pool,
      deps.llmCfg,
      { tenantId: target.tenantId, leadId: target.leadId, jobId: job.id },
      {
        candidateText: resposta.body,
        classes,
        ...(input.hint !== undefined ? { hint: input.hint } : {}),
        // O knob FOLLOWUP_AI_MODEL do `.env`: escolha de quem opera a instalação.
        ...(deps.knobs.followupAi?.model !== undefined ? { model: deps.knobs.followupAi.model, modeloDoAmbiente: true as const } : {}),
      },
      { ...(deps.registry !== undefined ? { registry: deps.registry } : {}), log: runLog },
    ).catch((erro: unknown) => {
      // Sem a saída dela o job vai ser repetido: o Jev fica sem par agora, e a
      // repetição completa o par (`registrarFollowupDoJev`).
      jev.observar(null);
      throw erro;
    });
    // O par só leva a saída DEPOIS de ela concluir o passo: se a conclusão cair,
    // o retry classifica de novo — e pode escolher outra —, e o par tem de ser
    // com a saída que moveu o fluxo, não com a desta tentativa.
    // ponytail: a conclusão que o motor descarta calada (o nó já andou por
    // outro job) ainda observa; o par que fica é o de quem gravou primeiro.
    await complete(pool, { jobId:job.id,jobClaim:claimOfJob(job), organizationId: target.tenantId, enrollmentId, nodeId, result: { kind: 'classified', class: cls } }).catch((erro: unknown) => {
      jev.observar(null);
      throw erro;
    });
    jev.observar(cls);
    return;
  }

  // 'plan_timing' — o acionamento do fluxo: planeja TODAS as esperas adaptativas
  // de uma vez. Sem esperas no payload não há o que planejar, e chamar o modelo
  // para devolver um plano vazio seria pagar por nada.
  const esperas = input.waits ?? [];
  if (esperas.length === 0) {
    throw new Error('turno de planejamento de tempo sem esperas no payload — o engine só o enfileira quando há espera adaptativa');
  }
  const context = await getLeadContext(
    pool,
    deps.crmCfg,
    { tenantId: target.tenantId, leadId: target.leadId, fuso: await fusoDaOrganizacao(pool, target.tenantId, runLog) },
    { historyLimit: deps.knobs.historyLimit, maxTokens: deps.knobs.maxContextTokens },
  );
  if (!context.ok) {
    throw new Error(`turno de planejamento de tempo do fluxo falhou em get_lead_context (${context.error.code})`);
  }
  const plano = await planFollowupTiming(
    pool,
    deps.llmCfg,
    { tenantId: target.tenantId, leadId: target.leadId, jobId: job.id },
    {
      context: context.context,
      esperas,
      // O knob FOLLOWUP_AI_MODEL do `.env`: escolha de quem opera a instalação.
        ...(deps.knobs.followupAi?.model !== undefined ? { model: deps.knobs.followupAi.model, modeloDoAmbiente: true as const } : {}),
    },
    { ...(deps.registry !== undefined ? { registry: deps.registry } : {}), log: runLog, clock },
  );
  await complete(pool, {
    jobId:job.id,jobClaim:claimOfJob(job),
    organizationId: target.tenantId,
    enrollmentId,
    nodeId,
    result: { kind: 'planned', propostas: plano.propostas, modelo: plano.modelo },
  });
}

/**
 * Re-entrada DETERMINÍSTICA (F3-04): carrega o template ativo por ponteiro, escolhe a
 * variante do lead (hash — acc2) e a envia SEM LLM. Enviar continua sendo o sink
 * idempotente (F2-06) ATRÁS da cadeia de guardrails (F2-13): STOP/anti-ban/spinning
 * rodam igual ao caminho do agente — só o modelo é pulado ($0). Fora da janela
 * anti-ban o envio é RE-AGENDADO (nunca dropado — acc3).
 */
async function runDeterministicReentry(
  deps: InboundTurnDeps,
  job: JobRow,
  pool: pg.Pool,
  ctx: { workerId: string },
  clock: () => Date,
  target: ReentrySendTarget,
): Promise<void> {
  const template = await loadReentryTemplate(pool, target.tenantId);
  if (template === null) {
    throw new Error('re-entrada determinística sem template apontado para o tenant — publique um template e mova o ponteiro');
  }
  // Re-entrada por template: honra a camada da organização, como na main.
  await sendFixedOutbound(
    deps,
    job,
    pool,
    ctx,
    clock,
    target,
    pickReentryVariant(target.leadId, template.variants),
    true,
  );
}

/**
 * `{{volta}}`/`{{voltas}}` PRIMEIRO e, com o contexto do contato e do negócio
 * (#2528), o resto pelo MESMO renderizador das automações: `{{nome}}`,
 * `{{primeiro_nome}}`, `{{contact.*}}` e `{{lead.*}}` saem preenchidos, e
 * marcação sem valor sai da frase junto com o espaço vizinho — nunca `{{...}}`
 * cru ao cliente. Sem contexto (chamador que não leu) o comportamento é o de
 * antes: só a volta.
 */
function interpolarVoltaDoPayload(
  texto: string,
  index: number | undefined,
  total: number | undefined,
  contexto?: Record<string, unknown> | null,
): string {
  const comVolta =
    index === undefined || total === undefined
      ? texto
      : texto.replaceAll('{{volta}}', String(index)).replaceAll('{{voltas}}', String(total));
  return contexto ? renderizarTextoDeFollowup(comVolta, contexto) : comVolta;
}

/**
 * O que um passo de envio sem IA manda.
 *
 * `modelo_aprovado` carrega, além do corpo RENDERIZADO (é ele que os gates de
 * conteúdo avaliam), o nome e o idioma que o canal precisa para disparar o modelo.
 * `recusado` é configuração que não pode sair — o passo é pulado com o motivo, em
 * vez de a fila re-tentar até matar a inscrição por algo que tempo não conserta.
 */
type PassoSemIa =
  | {
      tipo: 'texto';
      body: string;
      /**
       * #2734/#5277 — os arquivos do passo, na ordem em que devem sair. Um
       * (mídia por URL do nó, ou Resposta rápida com uma imagem) ou mais
       * (Resposta rápida com imagem + áudio, até o teto de 5). O `body` é a
       * LEGENDA do primeiro que a aceita — áudio não aceita (#3151).
       */
      midias?: readonly MidiaComLegenda[];
      /**
       * #5277 — SÓ a Resposta rápida: o texto dela é conteúdo para o cliente e,
       * com áudio (que não leva legenda), sai numa bolha própria antes da voz.
       * Ausente no passo de áudio do NÓ, cujo texto não sai (#5475).
       */
      textoAntesDoAudio?: true;
      /**
       * #4429 — as redações do MESMO passo na ordem da vez (a primeira é o
       * `body`). Presente só quando o passo tem mais de uma; ausente no passo de
       * uma redação e no job antigo, e aí a escolha do envio não tem por onde
       * desviar.
       */
      variacoes?: string[];
    }
  | {
      tipo: 'modelo_aprovado';
      body: string;
      /**
       * #4835 — o corpo pode sair como TEXTO LIVRE com a janela aberta: só
       * modelo de MARKETING (o único em que a troca economiza com certeza) e sem
       * nada que o texto não carrega (`modeloPerdeAlgoComoTexto`).
       */
      modelo: { name: string; language: string; values: Record<string, string>; podeVirarTexto: boolean };
    }
  | { tipo: 'recusado'; motivo: string };

/** #2734 — mídia do passo: imagem, vídeo, áudio ou documento, por URL, com o `body` como LEGENDA. */
export type MidiaComLegenda = {
  url: string;
  /** `sticker` só quando o passo pediu figurinha (`aplicarEnviarComo`). */
  type: TipoDaMidiaEnviada;
  mime: string;
  /** Vídeo como nota de vídeo (o "vídeo bolinha"). */
  comoNotaDeVideo?: true;
};

async function resolveFlowSendBody(
  pool: pg.Pool,
  tenantId: string,
  channelSessionId: string,
  /** `job.contact_id` — de quem é este texto (#2528). */
  contactId: string,
  input: {
    fixedBody: string | undefined;
    /** #4429 — as redações do MESMO passo, na ordem da vez (a preferida primeiro). */
    fixedVariacoes: string[] | undefined;
    /** #2734 — mídia opcional do passo (`media_url` do nó de ação). */
    fixedMediaUrl: string | undefined;
    /** #5277 (item 1) — arquivo subido pela tela (`media_storage_path` do nó). */
    fixedMediaStoragePath: string | undefined;
    /** Figurinha / nota de vídeo — ver `aplicarEnviarComo`. */
    fixedEnviarComo?: EnviarComo | undefined;
    templateId: string | undefined;
    templateValues: VariaveisDoModelo | undefined;
    voltaIndex: number | undefined;
    voltaTotal: number | undefined;
  },
  /**
   * #5277 — assina o arquivo da Resposta rápida no instante do envio. O
   * default assina pelo Storage (service role); o turno recebe o seam para o
   * teste poder provar o payload sem tocar em ambiente.
   */
  assinarMidiaDaResposta: AssinadorDeMidiaDaResposta = assinadorDoStorage,
): Promise<PassoSemIa | null> {
  // O `fixed_body` já chega renderizado do enfileiramento (`lib/followup/engine.ts`),
  // ou é a confirmação, que é dado do contato. Renderizar de novo leria o que veio
  // do cadastro como modelo — por isso aqui ele só ganha a volta, nunca o contexto.
  if (input.fixedBody !== undefined) {
    const body = interpolarVoltaDoPayload(input.fixedBody, input.voltaIndex, input.voltaTotal);
    /**
     * #4429 — AS OUTRAS REDAÇÕES, JÁ RENDERIZADAS no enfileiramento
     * (`lib/followup/engine.ts`), aqui só com a volta — a mesma passada do
     * `fixed_body`, e nada de contexto: o que veio do cadastro não é modelo.
     * Duplicata some para a janela não contar duas vezes a mesma candidata.
     */
    const redacoesDoPayload = input.fixedVariacoes === undefined
      ? undefined
      : input.fixedVariacoes
          .map((redacao) => interpolarVoltaDoPayload(redacao, input.voltaIndex, input.voltaTotal))
          .filter((redacao, indice, todas) => todas.indexOf(redacao) === indice);
    // Uma redação só não é escolha: ausente mantém o passo de hoje e o job antigo
    // no caminho sem desvio (e a janela nem é lida).
    const variacoes = redacoesDoPayload !== undefined && redacoesDoPayload.length > 1 ? redacoesDoPayload : undefined;
    // #2734 — MÍDIA DO PASSO. O que não é um arquivo identificável é recusa de
    // CONFIGURAÇÃO: o passo é pulado com o motivo (mesmo desfecho do modelo que
    // não pode sair) em vez de a fila re-tentar algo que tempo não conserta — e
    // em vez de mandar o texto solto, que era o comportamento equivalente a
    // prometer uma imagem que não vem.
    if (input.fixedMediaUrl !== undefined || input.fixedMediaStoragePath !== undefined) {
      // #5277 (item 1) — a régua é UMA: `resolverMidiaDoPasso` classifica a URL
      // colada (como antes) E assina o caminho do arquivo subido pela tela, na
      // hora do envio. Sem arquivo e sem URL vazia, o passo é de texto puro.
      const resolvida = await resolverMidiaDoPasso(
        tenantId,
        { media_url: input.fixedMediaUrl, media_storage_path: input.fixedMediaStoragePath },
        assinarMidiaDaResposta,
      );
      if (!resolvida.ok) return { tipo: 'recusado', motivo: resolvida.motivo };
      if (resolvida.midia === null) return { tipo: 'texto', body, ...(variacoes ? { variacoes } : {}) };
      // Figurinha / nota de vídeo: a escolha do passo sobre o arquivo já
      // classificado. Fora do tipo que descreve, o arquivo sai como antes.
      const escolha = aplicarEnviarComo(resolvida.midia.type, resolvida.midia.mime, input.fixedEnviarComo);
      return {
        tipo: 'texto',
        body,
        midias: [{ ...resolvida.midia, ...escolha }],
        ...(variacoes ? { variacoes } : {}),
      };
    }
    return { tipo: 'texto', body, ...(variacoes ? { variacoes } : {}) };
  }
  if (input.templateId === undefined) return null;
  const { rows } = await pool.query<{ body: string; midias?: unknown }>(
    // #5277 — a Resposta rápida é `body` + `midias` na MESMA linha. Ler só o
    // corpo era o defeito: a imagem e o áudio dela ficavam de fora sem aviso.
    `select body, midias from message_templates where organization_id = $1 and id = $2 limit 1`,
    [tenantId, input.templateId],
  );
  const body = rows[0]?.body;
  const midiasGravadas = rows[0]?.midias;
  // A resposta rápida pode ser SÓ mídia (corpo vazio): a mídia sozinha já é
  // conteúdo, e o passo tem de sair por ela — nunca cair no modelo aprovado.
  const midias =
    body === undefined && midiasGravadas === undefined
      ? { ok: true as const, midias: [] }
      : midiasDaRespostaRapida(midiasGravadas, tenantId, input.templateId);
  if (!midias.ok) return { tipo: 'recusado', motivo: midias.motivo };
  if (midias.midias.length > 0) {
    const preparadas = await prepararMidiasDaRespostaRapida(assinarMidiaDaResposta, {
      body: typeof body === 'string' ? body : '',
      midias: midias.midias,
    });
    if (!preparadas.ok) return { tipo: 'recusado', motivo: preparadas.motivo };
    // #2528 — o corpo de `message_templates` só existe aqui: esta é a passada única dele.
    const contexto = await contextoDoContato(pool, tenantId, contactId);
    return {
      tipo: 'texto',
      body:
        typeof body === 'string' && body.length > 0
          ? interpolarVoltaDoPayload(body, input.voltaIndex, input.voltaTotal, contexto)
          : '',
      midias: preparadas.midias,
      textoAntesDoAudio: true,
    };
  }
  if (body !== undefined && body.length > 0) {
    // #2528 — o corpo de `message_templates` só existe aqui: esta é a passada única dele.
    const contexto = await contextoDoContato(pool, tenantId, contactId);
    return { tipo: 'texto', body: interpolarVoltaDoPayload(body, input.voltaIndex, input.voltaTotal, contexto) };
  }
  // Não é texto pronto: pode ser um modelo APROVADO do canal. Até aqui o passo só
  // lia `message_templates`, e um fluxo apontado para um modelo aprovado — o único
  // envio que passa com a janela de 24 h fechada — morria neste `throw` no primeiro
  // disparo, depois de o editor ter aceitado e publicado o grafo.
  const aprovado = await resolveModeloAprovado(pool, tenantId, channelSessionId, input.templateId, {
    contactId,
    variaveis: input.templateValues,
  });
  if (aprovado === null) {
    throw new Error('followup_turn sem modelo de mensagem — o template_id do passo não existe nesta organização');
  }
  return aprovado;
}

/**
 * Um modelo aprovado do canal (`meta_templates.id`), pronto para sair NESTA
 * conexão. `null` = o id não é de modelo do canal nesta organização.
 *
 * O id aponta uma linha, mas quem vale é a definição da conexão da conversa
 * (`definicaoNaConexao`, a mesma regra do `send_template` do agente): dois números
 * podem espelhar o mesmo nome, e disparar a linha de outra conta é recusa certa.
 *
 * VARIÁVEIS (`{{1}}`, `{{2}}`…) saem do mapa do passo (`variaveis`): nome do
 * contato ou campo do negócio, lidos AGORA — um passo que sai horas depois usa o
 * dado de agora (`lib/channels/meta/variaveis-do-fluxo.ts`). Variável sem origem
 * ou vazia neste contato recusa o passo com o motivo: mandar o marcador cru ou
 * um parâmetro em branco ao cliente seria pior. E a recusa é AQUI, e não no
 * envio: lá ela viraria envio falho e re-tentativa por algo que tempo não conserta.
 */
async function resolveModeloAprovado(
  pool: pg.Pool,
  tenantId: string,
  channelSessionId: string,
  metaTemplateId: string,
  alvoDasVariaveis: { contactId: string; variaveis: VariaveisDoModelo | undefined },
): Promise<PassoSemIa | null> {
  const { rows } = await pool.query<{ name: string; language: string }>(
    `select name, language from meta_templates where organization_id = $1 and id = $2 limit 1`,
    [tenantId, metaTemplateId],
  );
  const alvo = rows[0];
  if (alvo === undefined) return null;
  const linha = await definicaoNaConexao<{
    components: unknown;
    parameter_format: string;
    status: string;
    category: string | null;
  }>(
    pool,
    ['components', 'parameter_format', 'status', 'category'],
    { organizationId: tenantId, name: alvo.name, language: alvo.language, channelSessionId },
  );
  if (linha === null) {
    return { tipo: 'recusado', motivo: `O modelo "${alvo.name}" não existe no número desta conversa.` };
  }
  if (!isStatusSendable(linha.status)) {
    return {
      tipo: 'recusado',
      motivo: `O modelo "${alvo.name}" está ${linha.status} na plataforma — só modelo aprovado pode ser enviado.`,
    };
  }
  const meta = { name: alvo.name, language: alvo.language, parameterFormat: linha.parameter_format };
  const contrato = deriveTemplateContract({
    name: alvo.name,
    language: alvo.language,
    parameter_format: linha.parameter_format,
    components: linha.components as never,
  });
  let values: Record<string, string> = {};
  if (contrato.slots.length > 0) {
    const dados = await dadosParaVariaveis(pool, tenantId, alvoDasVariaveis.contactId);
    const resolucao = resolverVariaveisDoModelo(contrato, alvoDasVariaveis.variaveis, dados);
    if (!resolucao.ok) {
      return {
        tipo: 'recusado',
        motivo: `O modelo "${alvo.name}" não pode sair: ${resolucao.problemas.join('; ')}.`,
      };
    }
    values = resolucao.values;
  }
  return {
    tipo: 'modelo_aprovado',
    body: renderTemplateBody(linha.components, values, meta),
    modelo: {
      name: alvo.name,
      language: alvo.language,
      values,
      // #4835/#5835 — MARKETING e UTILIDADE trocam de via; categoria ausente ou
      // fora dessas duas fica como modelo. A conta de dinheiro está em
      // `modeloPodeVirarTexto`, logo abaixo — é UMA regra, e é aqui que ela mora.
      podeVirarTexto: modeloPodeVirarTexto(linha.category, linha.components),
    },
  };
}

/**
 * #4835/#5835 — o modelo pago pode sair como mensagem de SERVIÇO (texto livre)?
 *
 * ─── Por que a utilidade entrou (e por que ela tinha ficado de fora) ────────
 *
 * O #4935 trocou só MARKETING, porque a conta parecia incerta: desde 01/10/2026
 * a utilidade enviada DENTRO da janela de 24 h é tarifada, e a mensagem de
 * serviço (o texto livre) só é grátis até 1.000 por número/mês. A frase que ficou
 * no código foi "a troca pode custar o mesmo ou mais".
 *
 * Medido no rate card de 01/10/2026: a tarifa da mensagem de serviço é a MESMA
 * da utilidade. Então a troca nunca custa mais —
 *
 *   - dentro das 1.000 mensagens de serviço do mês: grátis × tarifa = ganho certo;
 *   - depois da franquia: serviço = utilidade = empate exato.
 *
 * Ou seja, o "mais" não existe; o pior caso é o mesmo dinheiro, gasto por outra
 * via. E a via nova é a que carrega o MESMO conteúdo: `renderTemplateBody`
 * (cabeçalho de texto + corpo) já está renderizado, e a guarda estrutural abaixo
 * recusa a troca quando o texto perderia botão, carrossel, mídia ou rodapé.
 *
 * `AUTHENTICATION` continua de fora de propósito: OTP fora de modelo aprovado
 * não é o mesmo produto (o cliente perde o "copiar código" e o formato que a
 * plataforma entrega), e a economia é a mesma da utilidade — sem ganho que pague
 * a diferença de entrega.
 */
function modeloPodeVirarTexto(categoria: string | null, components: unknown): boolean {
  const c = categoria?.toUpperCase();
  if (c !== 'MARKETING' && c !== 'UTILITY') return false;
  return !modeloPerdeAlgoComoTexto(components);
}

/**
 * #4835 — o modelo tem algo que o texto livre não carrega.
 *
 * Conta: `BUTTONS` com pelo menos um botão; carrossel; `HEADER` de mídia
 * (imagem, vídeo, documento, localização); qualquer `FOOTER`. O texto enviado é
 * `renderTemplateBody` — cabeçalho de TEXTO e corpo —, então essas partes
 * sumiriam e o cliente receberia menos do que o operador configurou. Com
 * qualquer uma delas, o modelo pago é o único envio honesto.
 */
function modeloPerdeAlgoComoTexto(components: unknown): boolean {
  if (!Array.isArray(components)) return false;
  return components.some((componente) => {
    if (componente === null || typeof componente !== 'object') return false;
    const c = componente as { type?: unknown; format?: unknown; buttons?: unknown; cards?: unknown };
    const tipo = typeof c.type === 'string' ? c.type.toUpperCase() : '';
    if (tipo === 'BUTTONS' && Array.isArray(c.buttons) && c.buttons.length > 0) return true;
    if (tipo === 'FOOTER') return true;
    if (tipo === 'HEADER') {
      const formato = typeof c.format === 'string' ? c.format.toUpperCase() : 'TEXT';
      return formato !== 'TEXT';
    }
    return tipo === 'CAROUSEL' || (Array.isArray(c.cards) && c.cards.length > 0);
  });
}

/**
 * O nome do contato e os campos do negócio MAIS RECENTE dele — o mesmo negócio
 * que o motor do fluxo lê para as condições (`loadLeadFacts`, em
 * `lib/followup/turn-bridge.ts`). Só roda quando o modelo tem variável.
 */
async function dadosParaVariaveis(
  pool: pg.Pool,
  tenantId: string,
  contactId: string,
): Promise<{ nomeDoContato: string | null; camposDoNegocio: Record<string, unknown> }> {
  const [contatos, negocios] = await Promise.all([
    pool.query<{ name: string | null; display_name: string | null }>(
      `select name, display_name from contacts where organization_id = $1 and id = $2`,
      [tenantId, contactId],
    ),
    pool.query<{ custom_fields: Record<string, unknown> | null }>(
      `select custom_fields from crm_leads where organization_id = $1 and contact_id = $2
       order by updated_at desc limit 1`,
      [tenantId, contactId],
    ),
  ]);
  return {
    nomeDoContato: nomeDoContato(contatos.rows[0] ?? null),
    camposDoNegocio: negocios.rows[0]?.custom_fields ?? {},
  };
}

/**
 * A janela de 24 h desta conversa está fechada? Mesmo insumo do gate da cadeia
 * (`readLastInboundAt` em before-send.ts: a conversa do contato NESTE número) e a
 * mesma conta (`estadoDaJanela`) — decidir aqui com outra régua faria o plano B
 * sair quando a cadeia deixaria a IA passar, ou o contrário.
 */
async function janelaFechada(pool: pg.Pool, target: ReentrySendTarget, agora: Date): Promise<boolean> {
  const { rows } = await pool.query<{ provider: string | null; last_inbound_at: Date | null }>(
    `select s.provider,
            (select c.last_inbound_at from conversations c
              where c.organization_id = s.organization_id and c.contact_id = $3
                and c.channel_session_id = s.id
              order by c.last_inbound_at desc nulls last
              limit 1) as last_inbound_at
       from channel_sessions s
      where s.organization_id = $1 and s.id = $2`,
    [target.tenantId, target.channelSessionId, target.leadId],
  );
  const linha = rows[0];
  if (linha === undefined) return false;
  const ultimo = linha.last_inbound_at === null ? null : new Date(linha.last_inbound_at).toISOString();
  return estadoDaJanela(linha.provider, ultimo, agora).tipo === 'fechada';
}

/**
 * O canal desta sessão entrega figurinha e nota de vídeo? Lido do PROVEDOR
 * (capability), como `janelaFechada`, e pela mesma razão: `tipoDoEnvioNoCanal`
 * precisa ser aplicado ANTES de decidir se o texto do passo chega ao cliente
 * (#6279). Falha de leitura responde as duas `false` — o mesmo fail-closed de
 * `capacidadesDeMidiaDoCanal`, igual ao rebaixamento do handler de envio.
 */
async function capacidadesDeMidiaDoNumero(
  pool: pg.Pool,
  tenantId: string,
  channelSessionId: string,
): Promise<Pick<ChannelCapabilities, "figurinha" | "notaDeVideo">> {
  try {
    const { rows } = await pool.query<{ provider: string | null }>(
      `select s.provider from channel_sessions s where s.organization_id = $1 and s.id = $2 limit 1`,
      [tenantId, channelSessionId],
    );
    return capacidadesDeMidiaDoCanal(rows[0]?.provider);
  } catch {
    return { figurinha: false, notaDeVideo: false };
  }
}

/**
 * Envia `body` pela cadeia de guardrails, sem LLM. Distingue aceito, adiado e veto terminal.
 *
 * ─── Por que a camada semântica é PARÂMETRO, e não uma decisão só ───────────
 *
 * Esta função tem dois chamadores, e eles NÃO querem a mesma coisa:
 *
 *  - **texto do fluxo** (`action.mode=text`, `runFlowDrivenTurn`) — é do
 *    operador, e a classificação semântica de promessa exige LLM: ligá-la ali
 *    barrava o 1º outbound de captação de quem não tem BYOK. Passa `false`, e
 *    essa é a decisão original deste PR, mantida com a razão que ela já tinha.
 *
 *  - **re-entrada determinística por TEMPLATE** (`runDeterministicReentry`) —
 *    na `main` ela SEMPRE passou pela camada quando a organização a liga
 *    (`camadaLigada(camadasDaOrg.promessa_semantica, …)`), pelo motivo escrito
 *    lá: "a re-entrada determinística passa pela MESMA cadeia, então tem de
 *    honrar a MESMA preferência. Ler só no inbound deixaria a camada ligada num
 *    caminho e desligada no outro, para a mesma organização."
 *
 * Ao unificar os dois chamadores numa função só, a razão do primeiro passou a
 * valer para o segundo em silêncio — e a escolha que a organização faz na tela
 * virava dado gravado e ignorado pelo motor. `tests/unit/camada-lida-no-motor.test.ts`
 * existe exatamente para isso, e o cabeçalho dele conta que uma sabotagem desta
 * linha deixou 13 testes verdes.
 *
 * STOP / anti-ban / spinning / LGPD continuam na cadeia nos DOIS casos.
 */
async function sendFixedOutbound(
  deps: InboundTurnDeps,
  job: JobRow,
  pool: pg.Pool,
  ctx: { workerId: string },
  clock: () => Date,
  target: ReentrySendTarget,
  body: string,
  /** `true` só na re-entrada por template — ver o cabeçalho. */
  comCamadaSemantica: boolean,
  /**
   * Presente = `body` é um modelo APROVADO do canal, já renderizado. A cadeia inteira
   * continua valendo (stop, LGPD, horário); só o gate da janela de 24 h o deixa
   * passar, que é o que um modelo aprovado é — como no `send_template` do agente.
   */
  modelo?: { name: string; language: string; values: Record<string, string> },
  /**
   * #2734/#5277 — presentes = o envio sai como MÍDIA (imagem, vídeo, áudio ou
   * documento, #2972) e o `body` é a LEGENDA da primeira que a aceita.
   * O caminho é o de sempre: `channel.send` → `sendTurnMessage` → `sendMessageHandler`,
   * o MESMO que o Inbox e as campanhas usam. `storagePath` (foto de produto) e `url`
   * (mídia do passo e da Resposta rápida) convivem no mesmo campo — ver `ChannelSendInput`.
   *
   * Mais de uma mídia = mais de uma bolha, cada uma com o `seq` dela (a
   * identidade de idempotência é `unique (job_id, seq)`, então o reprocesso do
   * job não repete bolha já entregue).
   */
  midias?: readonly MidiaComLegenda[],
  /**
   * #4429 — as redações do MESMO passo, na ORDEM DA VEZ (a primeira é o
   * `body`). Presente = há escolha a fazer com a janela de repetição na mão;
   * ausente = passo de uma redação só e job antigo, byte a byte como antes.
   */
  variacoes?: readonly string[],
  /** #5277 — ver `PassoSemIa.textoAntesDoAudio`. */
  textoAntesDoAudio = false,
  /**
   * #6130 — O PASSO QUE PAROU NO MEIO, FORA DO TIPO DO DESFECHO.
   *
   * A pausa da IA no meio de um passo multi-bolha devolve o `deferred` que já
   * existe (mesma `reason` do portão do começo), mas o job adiado é o MESMO e a
   * bolha interrompida é informação de quem chamou — não cabem nos três estados
   * da cerca de desfecho terminal. Por isso sai por aqui, e só quando parou.
   */
  aoPararNoMeio?: (pausa: { until: Date; bolhasEnviadas: number }) => void,
): Promise<EnvioFixoDesfecho> {
  const { tenantId, leadId, channelSessionId, conversationId } = target;
  const runLog = withFields(deps.log, { job_id: job.id, tenant_id: tenantId, lead_id: leadId });

  if (await isLeadInHandoff(pool, tenantId, leadId, { conversationId })) {
    // #3974 — A OPÇÃO POR FLUXO "enviar mesmo com a conversa atribuída".
    //
    // O dono da conversa (assumir/atribuir) grava `bot_silenced_until =
    // 'infinity'`, e era aqui que o passo de TEXTO do fluxo morria — mesmo com
    // `handoff_policy = 'allow'`, porque este veto lê o silêncio, não a política.
    // A opção vence SÓ a posse: `force_human`, `ai_opt_out`, contato interno,
    // contato bloqueado e as janelas continuam valendo (os três primeiros pelo
    // próprio `isLeadInHandoff` + `liberaEnvioComODono`, os demais na cadeia).
    // O veto da IA não é tocado aqui — este caminho só envia texto de operador.
    const enrollmentId =
      typeof job.payload.followup_enrollment_id === 'string'
        ? job.payload.followup_enrollment_id
        : null;
    const liberado = await liberaEnvioComODono(pool, {
      organizationId: tenantId,
      contactId: leadId,
      enrollmentId,
    });
    if (!liberado) {
      // #7434 — o worker usa a MESMA regra pura do cron (`decidirDesfechoDoVeto`):
      // com `allow` em veto de pessoa o passo adia (nunca cancela); em `ai_opt_out`
      // ou contato interno encerra com o motivo real do veto.
      if (enrollmentId !== null) {
        const desfecho = await desfechoDoVetoNoWorker(
          pool,
          { organizationId: tenantId, contactId: leadId, conversationId, enrollmentId },
          clock(),
        );
        runLog.info(
          'envio fixo bloqueado — desfecho decidido pela política do fluxo e motivo do veto',
          { kind: job.kind, desfecho: desfecho.kind, reason: desfecho.reason },
        );
        if (desfecho.kind === 'deferred') {
          await rescheduleReentry(pool, {
            tenantId,
            leadId,
            jobId: job.id,
            at: desfecho.until,
            payload: job.payload,
          });
          return {
            kind: 'deferred',
            until: desfecho.until,
            reason: desfecho.reason,
            janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, tenantId, channelSessionId),
          };
        }
        return { kind: 'skipped', reason: desfecho.reason };
      }
      // Três causas no MESMO veto (#2353): handoff humano (`force_human`), a marca
      // permanente "sempre atendimento humano" (`ai_opt_out`) e a etiqueta de
      // contato interno. O texto nomeia as três — dizer só "opt-out" atribuía a
      // parada a um motivo que pode não ser o do contato.
      runLog.info(
        'envio fixo pulado — contato silenciado para o envio automático (handoff humano, opt-out de IA ou etiqueta de contato interno)',
        { kind: job.kind },
      );
      return { kind: "skipped" };
    }
    runLog.info('envio fixo liberado pela opção do fluxo — a conversa está com uma pessoa', {
      kind: job.kind,
    });
  }

  // SEM gate near-dup AQUI (#2996, item 2 — pedido da triagem após medir os
  // caminhos reais): follow-up de promessa NÃO passa por `sendFixedOutbound` —
  // ele roda por `runAgentTurn` e cai no `send_message`, cujo gate em memória do
  // turno (com a janela desde a última inbound) já cobre a re-resposta quase
  // idêntica. Quem passa por aqui é texto fixo escrito pelo OPERADOR no passo do
  // fluxo e o modelo da re-entrada: bloquear a 2ª/3ª bolha de um laço com
  // `{{volta}}` ou a re-resposta de re-entrada sem resposta do lead seria sumir
  // com o follow-up sem aviso. Se um dia aparecer um caso concreto em que a
  // trava aqui é necessária, ele vira decisão de produto — não regra implícita.

  const context = await getLeadContext(
    pool,
    deps.crmCfg,
    { tenantId, leadId, fuso: await fusoDaOrganizacao(pool, tenantId, runLog) },
    { historyLimit: deps.knobs.historyLimit, maxTokens: deps.knobs.maxContextTokens },
  );
  if (!context.ok) {
    throw new Error(`envio fixo do follow-up falhou em get_lead_context (${context.error.code})`);
  }
  const optedOutThisTurn = context.context.contact.is_blocked;

  const channel = (deps.channel ?? ((p: pg.Pool) => new WahaChannelAdapter(p, deps.crmCfg)))(pool);

  // A escolha da ORGANIZAÇÃO, e não só o knob do `.env` do worker. Lida aqui, e
  // não no chamador, para que o único caminho até `runBeforeSend` seja também o
  // único lugar onde a preferência é consultada. Consulta só quando vale —
  // texto de fluxo não usa, e não deve pagar um round-trip por isso.
  const camadasDaOrg = comCamadaSemantica ? await lerCamadasDaOrg(pool, tenantId) : null;
  const camadaSemanticaLigada =
    camadasDaOrg !== null &&
    camadaLigada(camadasDaOrg.promessa_semantica, deps.knobs.promiseSemantic?.enabled === true);

  /**
   * ═══ A ESCOLHA DA REDAÇÃO OLHA A JANELA DE REPETIÇÃO (#4429, 2ª metade) ═══
   *
   * A rotação que escolheu o `body` no enfileiramento é CEGA à janela de
   * `outbound_copies` — e a janela é do NÚMERO, não da inscrição: cruza leads. Ela
   * só está fresca AQUI, imediatamente antes do gate que a mede. Então a escolha
   * acontece aqui: entre as redações do passo (ordem da vez, a preferida
   * primeiro), vence a de MENOR colisão, e o empate fica com a preferida — com a
   * janela limpa sai exatamente o `body` de sempre.
   *
   * NENHUMA passa ⇒ o passo é ADIADO, e não pulado. É o mesmo desfecho do caso
   * vizinho (`outside_window` logo abaixo): `skipped` na ponte CANCELA a inscrição,
   * e o lead ficaria sem a mensagem e sem o fluxo. O adiamento é limitado
   * (`MAX_ADIAMENTOS_POR_REPETICAO`), para nenhuma inscrição perseguir para sempre
   * uma janela que só anda com outros envios.
   */
  /**
   * #5475 — NO PASSO DE ÁUDIO O TEXTO NÃO SAI. A mensagem é de VOZ, sem legenda
   * (`lib/waha/media-send.ts` → `sendVoice`), então este `body` — que o editor
   * exige — não chega ao cliente. Duas consequências aqui:
   *
   *  - a escolha da redação pela janela (abaixo) não tem o que escolher: as
   *    redações do passo não são enviadas, e a escolha só podia ADIAR o passo
   *    por um texto que ninguém leria;
   *  - a chave da trava de repetição é o ARQUIVO, não o texto
   *    (`chaveDaCopia`): áudios diferentes com o mesmo texto deixam de colidir,
   *    e o MESMO áudio reenviado continua vetado.
   *
   * Figurinha e nota de vídeo também saem SEM legenda (`sendSticker` só leva o
   * arquivo; o `sendVideo` com `asNote` vai sem `caption`): valem as mesmas
   * duas consequências, pela mesma régua (`midiaAceitaLegenda`) — MAS SÓ NO
   * CANAL QUE AS ENTREGA. Num canal sem a capacidade, `tipoDoEnvioNoCanal`
   * rebaixa a figurinha a imagem e a nota de vídeo a vídeo comum, os dois COM
   * legenda: aí o texto chega ao cliente e a chave tem de voltar a ser o texto
   * (#6279). Por isso a escolha do canal é aplicada AQUI, antes de decidir se o
   * texto vai ao cliente e antes de montar as bolhas/bolha do envio.
   *
   * Imagem, vídeo comum e documento saem COM legenda — nesses o `body` chega ao
   * cliente e o caminho segue exatamente o de antes.
   */
  // As bolhas que o passo vai emitir (a mesma régua do envio, abaixo): o texto
  // chega ao cliente se alguma bolha o leva sem mídia ou numa mídia que aceita
  // legenda. Modelo aprovado nunca leva mídia.
  // A escolha do CANAL sobre o arquivo (rebaixa figurinha a imagem e nota de
  // vídeo a vídeo comum onde ele não entrega as duas) é o que o cliente de fato
  // recebe — e é só para JULGAR esse recebimento. O envio abaixo segue com as
  // mídias do passo: o `sendMessageHandler` aplica a mesma régua no fim, e
  // mexer aqui também alteraria o payload sem necessidade.
  const midiasDoEnvio = modelo === undefined ? (midias ?? []) : [];
  const capacidadesDoCanal =
    midiasDoEnvio.length > 0
      ? await capacidadesDeMidiaDoNumero(pool, tenantId, channelSessionId)
      : null;
  const midiasQueChegamAoCliente =
    capacidadesDoCanal === null
      ? midiasDoEnvio
      : midiasDoEnvio.map((midia) => {
          const efetivo = tipoDoEnvioNoCanal(
            midia.type,
            midia.comoNotaDeVideo,
            capacidadesDoCanal,
            midia.mime,
          );
          return {
            url: midia.url,
            type: efetivo.type,
            mime: midia.mime,
            ...(efetivo.comoNotaDeVideo ? { comoNotaDeVideo: true as const } : {}),
          };
        });
  // #6130 — o passo adiado depois de entregar bolhas volta num job de id novo,
  // que o ledger `(job_id, seq)` não liga ao anterior: só as que faltam contam.
  const jaEntregues = bolhasJaEntregues(job.payload);
  const bolhasQueFaltam = bolhasDoPasso(body, midiasQueChegamAoCliente, textoAntesDoAudio).slice(jaEntregues);
  if (bolhasQueFaltam.length === 0) {
    runLog.info('envio fixo concluído — todas as bolhas saíram antes do adiamento', { bolhas_enviadas: jaEntregues });
    return { kind: 'sent' };
  }
  const textoVaiAoCliente = bolhasQueFaltam.some(
    (bolha) => bolha.body.trim() !== '' && (bolha.media === undefined || midiaAceitaLegenda(bolha.media)),
  );
  let corpo = body;
  if (variacoes !== undefined && textoVaiAoCliente) {
    const knobsDoNumero = await loadSpinningKnobs(pool, tenantId, channelSessionId, runLog);
    const janela = await loadRecentCopies(pool, tenantId, channelSessionId, knobsDoNumero.windowSize);
    const escolhida = redacaoQuePassaNaJanela(variacoes, janela, knobsDoNumero);
    if (escolhida === null) {
      return adiarPorRepeticao(pool, job, target, runLog, clock, 'mass_identical');
    }
    if (escolhida !== body) {
      runLog.info('redação do passo trocada pela janela de repetição', {
        redacoes: variacoes.length,
        janela: janela.length,
      });
      corpo = escolhida;
    }
  }

  /**
   * #6130 — A PARADA NO MEIO DO PASSO VOLTA POR AQUI, NÃO PELO `send`.
   *
   * O laço das bolhas roda dentro do `send` da cadeia de guardrails: o que ele
   * `return`a é o resultado do ENVIO, não o desfecho do passo. Então a parada
   * fica registrada nesta variável e é devolvida logo depois da cadeia — antes
   * de qualquer leitura do veto, porque a pausa não é veto: é espera.
   */
  type ParadaNoMeio =
    | { tipo: 'adiada'; until: Date; bolhasEnviadas: number }
    | { tipo: 'cancelada'; bolhasEnviadas: number };
  /**
   * A caixa (e não um `let` solto) é deliberada: variável só atribuída dentro do
   * `send` da cadeia é estreitada para `null` pelo TypeScript, e o `!== null` da
   * leitura depois da cadeia vira `never` — o typecheck quebra com "property does
   * not exist on type never". A leitura passa por uma função tipada, que devolve
   * o tipo declarado.
   */
  const estadoDaParada: { atual: ParadaNoMeio | null } = { atual: null };
  const lerParadaNoMeio = (): ParadaNoMeio | null => estadoDaParada.atual;

  type BolhaDoPasso = ReturnType<typeof bolhasDoPasso>[number];
  /**
   * #6130 — A PAUSA DA IA PODE CHEGAR NO MEIO DO PASSO.
   *
   * O portão do começo do turno/passo é uma FOTOGRAFIA: ele responde
   * "posso falar?" antes da primeira bolha. Um passo com várias mídias
   * emite uma bolha por arquivo, com o throttle + jitter do número entre
   * elas — segundos em que a IA pode ser pausada sem ninguém assumir a
   * conversa. Até aqui, a única régua reconferida a cada bolha era a da vez do
   * turno (`requireCurrentAutonomousTurn`), que vê revogação e devolução ao
   * automático, NÃO o silêncio: o passo terminava de sair depois da pausa.
   *
   * A reconferência usa a MESMA função do portão do passo
   * (`aplicarPessoaNoComandoAoTurno`), e não uma segunda cópia da regra: é ela
   * que conhece a `handoff_policy` do fluxo (`pause` adia, `cancel` encerra) e a
   * opção "enviar mesmo com a conversa atribuída" (#3974) — que libera SÓ a
   * posse, nunca `force_human`/`ai_opt_out`/contato interno nem a pausa sem dono.
   * Uma cópia crua de `isLeadInHandoff` aqui cortaria os fluxos que pediram para
   * enviar com dono.
   *
   * Só há o que interromper quando o passo emite MAIS DE UMA bolha: no passo de
   * uma bolha o portão do começo e o do envio são o mesmo instante, e não se paga
   * a leitura duas vezes. Fora de fluxo (job sem inscrição/nó) não existe
   * `handoff_policy` a consultar, e o portão do começo já cobre o caso.
   *
   * O resultado NÃO sai por `return` de dentro do `send` da cadeia: o que ele
   * devolve vai para os guardrails, não para `sendFixedOutbound`. A parada fica
   * registrada em `estadoDaParada` e quem a devolve é o próprio
   * `sendFixedOutbound`, depois da cadeia.
   */
  const enrollmentDoPasso =
    typeof job.payload.followup_enrollment_id === 'string'
      ? job.payload.followup_enrollment_id
      : null;
  const nodeDoPasso = typeof job.payload.node_id === 'string' ? job.payload.node_id : null;
  const pausaAntesDaBolha = async (
    bolhas: readonly BolhaDoPasso[],
    indice: number,
  ): Promise<boolean> => {
    if (bolhas.length < 2 || enrollmentDoPasso === null || nodeDoPasso === null) return false;
    const pessoa = await aplicarPessoaNoComandoAoTurno(
      pool,
      {
        organizationId: tenantId,
        enrollmentId: enrollmentDoPasso,
        nodeId: nodeDoPasso,
        contactId: leadId,
        // O passo manda texto pronto (corpo do operador ou modelo aprovado):
        // é o caso em que a opção #3974 vale, a mesma leitura do portão.
        passoDeTexto: true,
      },
      clock(),
    );
    if (pessoa === null) return false;
    if (pessoa.kind === 'cancelada') {
      estadoDaParada.atual = { tipo: 'cancelada', bolhasEnviadas: indice };
      runLog.info('passo do fluxo encerrado no meio — a política de handoff manda cancelar', {
        bolhas_enviadas: indice,
        bolhas_do_passo: bolhas.length,
        node_id: nodeDoPasso,
      });
      return true;
    }
    estadoDaParada.atual = { tipo: 'adiada', until: pessoa.ate, bolhasEnviadas: indice };
    runLog.info('passo do fluxo interrompido no meio — a IA está pausada sem ninguém assumir', {
      bolhas_enviadas: indice,
      bolhas_do_passo: bolhas.length,
      reconferir_em: pessoa.ate.toISOString(),
      node_id: nodeDoPasso,
    });
    return true;
  };

  const chain = await runBeforeSend({
    pool,
    log: runLog,
    tenantId,
    leadId,
    jobId: job.id,
    channelSessionId,
    body: corpo,
    // #5475 — quando o texto não sai (áudio, figurinha, nota de vídeo), a chave
    // é o arquivo; nos demais a cadeia usa o `body` final.
    // #6130 — na retomada, o texto que já saiu não pode colidir com ele mesmo.
    ...(textoVaiAoCliente
      ? {}
      : {
          chaveDeRepeticao:
            jaEntregues > 0
              ? chaveDaCopia({ body: `[arquivo] ${bolhasQueFaltam[0]?.media?.url ?? ''}`, midia: bolhasQueFaltam[0]?.media })
              : chaveDaCopia({ body: corpo, midia: midiasQueChegamAoCliente[0] }),
        }),
    optedOutThisTurn,
    crmDailyLimit: null,
    now: clock(),
    sleep: deps.sleep,
    lgpd: context.lgpd,
    ...(modelo !== undefined ? { isTemplate: true } : {}),
    ...(deps.knobs.disclosureMode !== undefined ? { disclosureMode: deps.knobs.disclosureMode } : {}),
    ...(camadaSemanticaLigada
      ? {
          classifyPromiseSemantic: (candidate: string) =>
            classifyPromise(
              pool,
              deps.llmCfg,
              { tenantId, leadId, jobId: job.id },
              // O knob PROMISE_SEMANTIC_MODEL do `.env`: escolha de quem opera a instalação.
              { candidate, ...(deps.knobs.promiseSemantic?.model !== undefined ? { model: deps.knobs.promiseSemantic.model, modeloDoAmbiente: true as const } : {}) },
              { ...(deps.registry !== undefined ? { registry: deps.registry } : {}), log: runLog },
            ),
        }
      : {}),
    send: (finalBody) =>
      // SAÍDA CONFIGURÁVEL: template (modelo) não conta nem leva — o corpo aprovado pelo canal não se altera.
      enviarComSaidaConfiguravel(
        {
          db: pool,
          organizationId: tenantId,
          // template (modelo) não conta nem leva: o corpo aprovado pelo canal não se altera.
          // Retomada (#6130): a mensagem já foi contada quando a 1ª bolha saiu.
          conversationId: jaEntregues > 0 ? null : modelo === undefined ? conversationId : null,
          via: "followup",
          // A mesma intenção do `channel.send` abaixo: o `queued` lança no `switch`
          // mais abaixo e o retry genérico da fila re-roda este job (gasta tentativa).
          mensagem: { jobId: job.id, seq: 1 },
          avisar: (m, c) => runLog.warn(m, c),
        },
        finalBody,
        async (corpoFinal) => {
          // #5277 — AS BOLHAS DO PASSO. Texto puro é UMA bolha, byte a byte como
          // antes; com mídia, cada arquivo é uma bolha com `seq` próprio (a
          // identidade idempotente é `unique (job_id, seq)`) e o texto é a
          // legenda da primeira que a aceita — áudio não aceita (#3151), então
          // uma resposta só de áudio leva o texto antes, em bolha própria.
          // Modelo aprovado nunca leva mídia: o corpo aprovado pelo canal manda.
          const bolhas = bolhasDoPasso(corpoFinal, midiasDoEnvio, textoAntesDoAudio);
          // Bolhas são mensagens físicas: entre elas, o throttle + jitter anti-ban
          // da CONEXÃO (0499), a mesma régua do turno de entrada. Lido só quando há
          // mais de uma — o texto puro não paga a ida ao banco.
          const pausaEntreBolhas =
            bolhas.length > 1
              ? (await loadChannelKnobs(pool, tenantId, channelSessionId, runLog)).knobs
              : null;
          const dormir = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
          let ultimo: Awaited<ReturnType<typeof channel.send>> | undefined;
          for (let indice = 0; indice < bolhas.length; indice += 1) {
            if (indice < jaEntregues) continue;
            const bolha = bolhas[indice]!;
            if (indice > jaEntregues && pausaEntreBolhas !== null) {
              await dormir(
                pausaEntreBolhas.throttleMs + Math.floor(Math.random() * pausaEntreBolhas.jitterMaxMs),
              );
            }
            // Conferida DEPOIS da pausa anti-ban e imediatamente antes do envio:
            // a pausa que chega durante o throttle também vale.
            if (await pausaAntesDaBolha(bolhas, indice)) {
              // Nada saiu nesta bolha. A cadeia recebe um resultado benigno
              // (`ultimo`) porque o passo JÁ entregou as anteriores; quem corta
              // de verdade é o `sendFixedOutbound`, depois da cadeia.
              return (
                ultimo ?? {
                  kind: 'already_sent' as const,
                  idempotencyKey: `pausa:${job.id}:${indice + 1}`,
                  messageId: null,
                }
              );
            }
            ultimo = await channel.send({
              tenantId, leadId, jobId: job.id, jobClaim: claimOfJob(job), seq: indice + 1,
              // #4370 — a fronteira do envio: a âncora `mensagem.seq` da saída configurável.
              envioSeq: 1,
              conversationId, body: bolha.body,
              ...(modelo !== undefined ? { template: modelo } : {}),
              // #2734/#5277 — a mídia da bolha: o `body` dela é a LEGENDA.
              ...(bolha.media !== undefined
                ? {
                    media: {
                      url: bolha.media.url,
                      mime: bolha.media.mime,
                      type: bolha.media.type,
                      ...(bolha.media.comoNotaDeVideo ? { comoNotaDeVideo: true as const } : {}),
                    },
                  }
                : {}),
            });
            // Bolha que não saiu interrompe a sequência: a próxima tentativa do
            // job reconcilia as já entregues pelo `seq` e continua daqui.
            if (ultimo.kind !== 'sent' && ultimo.kind !== 'already_sent') return ultimo;
          }
          if (ultimo === undefined) throw new Error('envio fixo sem bolha nenhuma — o passo não tem o que enviar');
          return ultimo;
        },
      ),
  });

  // #6130 — A PAUSA NO MEIO DO PASSO, ANTES DE QUALQUER LEITURA DO VETO.
  // A bolha interrompida não é veto: as anteriores já saíram e as seguintes só
  // esperam a reconferência. Ler o veto primeiro devolveria o passo ao caminho
  // de `skipped` (que CANCELA a inscrição) ou de re-tentativa (que faria o
  // passo terminar quando a pausa acabar).
  const paradaNoMeio = lerParadaNoMeio();
  if (paradaNoMeio !== null) {
    if (paradaNoMeio.tipo === 'cancelada') return { kind: 'skipped' };
    // A bolha interrompida vai para quem chamou (o job adiado é o MESMO, sem
    // gastar tentativa) e o desfecho volta como `deferred` — um dos três estados
    // do tipo, com a `reason` do portão do começo do passo.
    aoPararNoMeio?.({ until: paradaNoMeio.until, bolhasEnviadas: paradaNoMeio.bolhasEnviadas });
    return {
      kind: 'deferred',
      until: paradaNoMeio.until,
      reason: 'pessoa_no_comando',
      janelaRegulatoria: false,
    };
  }

  if (chain.status === 'vetoed') {
    if (chain.code === 'outside_window' && chain.nextAllowedAt !== undefined) {
      await rescheduleReentry(pool, {
        tenantId,
        leadId,
        jobId: job.id,
        at: chain.nextAllowedAt,
        payload: job.payload,
      });
      runLog.info('envio fixo re-agendado por janela anti-ban', {
        code: chain.code,
        next_run_at: chain.nextAllowedAt.toISOString(),
      });
      return {
        kind: "deferred",
        until: chain.nextAllowedAt,
        reason: chain.code,
        janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, tenantId, target.channelSessionId),
      };
    }
    /**
     * #4429 — A COLISÃO DE REPETIÇÃO ADIA, COMO A JANELA. O veto pode chegar por
     * aqui mesmo com a escolha acima: a janela lida há um instante pode ter
     * mudado (outro worker do mesmo número mandou), e o passo de UMA redação só
     * não tem escolha nenhuma a fazer — é este caminho que ele pega. Antes,
     * `skipped` cancelava a inscrição inteira.
     */
    if (chain.code === 'mass_identical') {
      return adiarPorRepeticao(pool, job, target, runLog, clock, chain.code);
    }
    runLog.info('envio fixo vetado pela cadeia — não re-agendado', { code: chain.code });
    // A janela de 24 h tem conserto do lado de quem opera (um modelo aprovado no
    // passo), então o dossiê a nomeia, como já faz com o passo que leva mídia.
    if (chain.code === 'messaging_window_closed') {
      return { kind: "skipped", reason: MOTIVO_DA_JANELA_DE_24H_FECHADA };
    }
    return { kind: "skipped" };
  }

  const outcome = chain.outcome;
  switch (outcome.kind) {
    case 'sent':
    case 'already_sent':
      runLog.info('envio fixo concluído', { kind: outcome.kind });
      return { kind: "sent" };
    case 'queued':
      throw new Error('envio fixo: mensagem aguardando o canal — não conclui o passo');
    case 'blocked':
      await applySendOutcome(pool, outcome, { jobId: job.id, workerId: ctx.workerId, tenantId, leadId, jobClaim:claimOfJob(job) }, {
        queuedRetryDelayMs: deps.knobs.queuedRetryDelayMs,
      });
      throw new JobSettledError('envio fixo vetado pelo sink (is_blocked) — job cancelado em definitivo');
    case 'failed':
      if (outcome.incerto) return { kind: "skipped", reason: MOTIVO_DO_ENVIO_INCERTO };
      throw new Error('envio fixo: CRM marcou o envio como failed — run re-tentado pela fila');
    case 'unavailable':
      throw new Error(`envio fixo: canal indisponível (${outcome.reason}) — run re-tentado pela fila`);
  }
}

/**
 * O canal desta conversa impõe a janela de 24 h? Lido do PROVEDOR (capability),
 * nunca do nome do canal, e só quando um adiamento está sendo registrado.
 *
 * O dado serve ao dossiê: `action_deferred` daqui carrega `janela_regulatoria`
 * junto com o motivo, para a linha do tempo não anunciar a janela da Meta numa
 * conexão por QR — que é o defeito medido na #4913. Falha de leitura responde
 * `false`: o adiamento já está decidido, e o erro não pode derrubá-lo.
 */
async function janelaRegulatoriaDoCanal(
  pool: pg.Pool,
  tenantId: string,
  channelSessionId: string | null | undefined,
): Promise<boolean> {
  if (!channelSessionId) return false;
  try {
    const { rows } = await pool.query<{ provider: string | null }>(
      `select provider from channel_sessions where organization_id = $1 and id = $2 limit 1`,
      [tenantId, channelSessionId],
    );
    return aJanelaRegulatoriaSeAplica(rows[0]?.provider);
  } catch {
    return false;
  }
}

/**
 * ADIA o passo em que a janela de repetição recusou TODAS as redações — e devolve
 * `skipped` quando o teto já foi usado.
 *
 * `skipped` na ponte CANCELA a inscrição (é o desfecho de hoje), então chegar
 * nele só depois de a janela ter tido chance de andar. O que se conta é quantos
 * adiamentos POR REPETIÇÃO este passo já teve (`action_deferred` com
 * `reason: mass_identical` nos eventos da inscrição): os adiamentos por janela
 * (`outside_window`) e por ritmo são outra coisa e não gastam este teto.
 */
async function adiarPorRepeticao(
  pool: pg.Pool,
  job: JobRow,
  target: ReentrySendTarget,
  runLog: ReturnType<typeof withFields>,
  clock: () => Date,
  motivo: string,
): Promise<EnvioFixoDesfecho> {
  const enrollmentId = typeof job.payload.followup_enrollment_id === 'string' ? job.payload.followup_enrollment_id : null;
  const nodeId = typeof job.payload.node_id === 'string' ? job.payload.node_id : null;
  const adiamentos =
    enrollmentId !== null && nodeId !== null
      ? await contarAdiamentosPorRepeticao(pool, target.tenantId, enrollmentId, nodeId)
      : 0;

  if (adiamentos >= MAX_ADIAMENTOS_POR_REPETICAO) {
    runLog.info('envio fixo vetado pela janela de repetição — o teto de adiamentos acabou, o passo encerra', {
      motivo,
      adiamentos,
    });
    return { kind: 'skipped' };
  }

  const until = new Date(clock().getTime() + ESPERA_POR_REPETICAO_MS);
  await rescheduleReentry(pool, {
    tenantId: target.tenantId,
    leadId: target.leadId,
    jobId: job.id,
    at: until,
    payload: job.payload,
  });
  runLog.info('envio fixo adiado pela janela de repetição — o passo continua devendo o envio', {
    motivo,
    next_run_at: until.toISOString(),
    adiamento: adiamentos + 1,
    teto: MAX_ADIAMENTOS_POR_REPETICAO,
  });
  return {
    kind: 'deferred',
    until,
    reason: motivo,
    janelaRegulatoria: await janelaRegulatoriaDoCanal(pool, target.tenantId, target.channelSessionId),
  };
}

/** Quantos adiamentos POR REPETIÇÃO este passo já teve — o teto de `adiarPorRepeticao`. */
async function contarAdiamentosPorRepeticao(
  pool: pg.Pool,
  tenantId: string,
  enrollmentId: string,
  nodeId: string,
): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n
       from followup_enrollment_events
      where organization_id = $1
        and enrollment_id = $2
        and node_id = $3
        and event_type = 'action_deferred'
        and payload->>'reason' = 'mass_identical'`,
    [tenantId, enrollmentId, nodeId],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Próxima abertura da janela de DISPARO do canal quando ela está fechada agora;
 * `null` quando o envio pode sair. É a mesma régua de `runAgentTurn` para a
 * retomada (`janelaDeEnvioAberta(agora, knobs, false)`), lida antes do turno
 * para que o adiamento volte ao enrollment (#3103).
 */
async function aberturaDaJanelaDeDisparo(
  pool: pg.Pool,
  target: ReentrySendTarget,
  agora: Date,
  log: Parameters<typeof loadChannelKnobs>[3],
): Promise<Date | null> {
  const { knobs } = await loadChannelKnobs(pool, target.tenantId, target.channelSessionId, log);
  if (janelaDeEnvioAberta(agora, knobs, false)) return null;
  return proximaAberturaDaJanela(agora, knobs, false);
}

/**
 * Re-agenda a re-entrada para `at` (próxima janela válida) num cron_job 'at' one-shot
 * (F3-01), reusando o payload de origem (mantém mode='template'). IDEMPOTENTE por job
 * de origem: dois runs do MESMO job (retry pós-crash) criam UM só cron. staggerWindowMs
 * 0 de propósito — o jitter anti-ban já está embutido em `at` (nextAllowedAt do gate),
 * não é um número novo escondido.
 *
 * #6130 — O CRON CRIA UM JOB DE ID NOVO, e a identidade do ledger é `(job_id, seq)`:
 * sem aviso, o job novo reenviaria as bolhas que este já entregou. Todo adiamento
 * passa por aqui, então é aqui que o payload leva quantas já saíram.
 * ponytail: check-then-insert é seguro porque o followup_turn de um lead roda numa lane
 * serializada (F2-03) e o retry é sequencial; se um dia rodar concorrente por lead, vira
 * unique index parcial em (tenant_id, lead_id, payload->>'reschedule_of').
 */
async function rescheduleReentry(
  pool: pg.Pool,
  input: { tenantId: string; leadId: string; jobId: string; at: Date; payload: Record<string, unknown> },
): Promise<void> {
  const { rowCount } = await pool.query(
    `select 1 from cron_jobs
     where organization_id = $1 and contact_id = $2 and payload->>'reschedule_of' = $3`,
    [input.tenantId, input.leadId, input.jobId],
  );
  if (rowCount !== null && rowCount > 0) {
    return; // já re-agendado para este job (idempotência)
  }
  const entregues = await contarBolhasEntregues(pool, input);
  await scheduleCronJob(pool, input.tenantId, {
    leadId: input.leadId,
    spec: { kind: 'at', at: input.at },
    jobKind: 'followup_turn',
    payload: {
      ...input.payload,
      reschedule_of: input.jobId,
      ...(entregues > 0 ? { bolhas_ja_entregues: entregues } : {}),
    },
    staggerWindowMs: 0,
  });
}

/** `bolhas_ja_entregues` do payload; qualquer outra coisa vale zero. */
function bolhasJaEntregues(payload: Record<string, unknown>): number {
  const n = payload.bolhas_ja_entregues;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Quantas bolhas do passo já saíram: as dos jobs anteriores (payload) mais as
 * deste, contadas em sequência no ledger.
 *
 * A `messages` decide porque um crash entre o envio e o ledger deixa a linha em
 * `requested` com a mensagem já entregue (a PK dela é a chave do ledger, como em
 * `reconcileAcceptedSend`).
 *
 * `queued` só conta quando o job novo repetiria o que já saiu ou ainda vai sair:
 *  - com `external_id`, ou sem marca de espera: o provedor pode já a ter;
 *  - texto em canal com `waha_session_name`: o vigia (`redriveQueued`) a manda;
 *  - o canal pediu para desacelerar: `reenvio-desacelerado.handler.ts` a manda.
 * As outras ninguém reenvia (canal oficial, mídia, adiada pela agenda): contá-las
 * concluiria o passo sem o cliente receber.
 */
export async function contarBolhasEntregues(
  pool: pg.Pool,
  input: { tenantId: string; jobId: string; payload: Record<string, unknown> },
): Promise<number> {
  const { rows } = await pool.query<{ seq: number }>(
    `select l.seq from send_ledger l
       left join messages m on m.organization_id = l.organization_id and m.id = l.id
       left join channel_sessions s on s.organization_id = m.organization_id and s.id = m.channel_session_id
      where l.organization_id = $1 and l.job_id = $2
        and (
          l.status = 'accepted'
          or m.status in ('sent', 'delivered', 'read')
          or (m.status = 'queued' and (
            m.external_id is not null
            or (m.metadata->>'queued_reason' is null and m.metadata->>'adiado_sem_envio' is null)
            or (m.metadata->>'queued_reason' is not null and m.type = 'text' and m.body is not null
                and s.waha_session_name is not null)
            or (right(m.metadata->>'queued_reason', 10) = '_throttled' and m.sent_via in ('ai', 'user'))
          ))
        )
      order by l.seq`,
    [input.tenantId, input.jobId],
  );
  let entregues = bolhasJaEntregues(input.payload);
  for (const { seq } of rows) if (Number(seq) === entregues + 1) entregues += 1;
  return entregues;
}
