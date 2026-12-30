import { lerCobranca } from "@/lib/pagamentos/cobranca";
import { EVENTO_DA_SITUACAO } from "@/lib/pagamentos/vocabulario";
import type { VariaveisDoModelo } from "@/lib/channels/meta/variaveis-do-fluxo";
import { pagamentoDoContato } from "@/lib/pagamentos/variaveis";
import type { EnviarComo } from "@/lib/messaging/media/enviar-como";
import { normalizarNota, type FaixaDaNota } from "@/lib/leads/score-writer";
import type { JobClaim } from "@/lib/agent-engine/queue/claim";
import { assertAgendaEffectSupabase } from "@/lib/agenda/efeito";
import { AgendaPuladoError } from "@/lib/agenda/escolha-no-envio";
import { escolhaDoFluxo } from "@/lib/agenda/escolha-no-envio-leitura";
import { AgendaDeferredError } from "@/lib/agenda/protecao-followup";
import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
import { isFollowupCasRecusado, StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { assertServiceBoundarySupabase } from "@/lib/atendimento/origem";
import {
  FollowupNaoComercialError,
  MOTIVO_DO_CANCELAMENTO_POR_CLASSIFICACAO,
  exigirFollowupComercial,
} from "@/lib/followup/elegibilidade-do-negocio";
/**
 * Follow-up flow engine — worker tick (Task 4.1). Orchestrates DB access
 * around the pure decisions in `node-handlers.ts`: claim due enrollments,
 * load the pinned graph + lead facts, run `processNode`, persist the result.
 *
 * `AdminClient` is a narrow interface (not `SupabaseClient` directly) so this
 * file is testable against the bare-Postgres harness used by
 * `tests/invariants/**` (no PostgREST there — see `pg-admin-client.ts` for
 * the pg-backed adapter used by the DB test) as well as production, where
 * `createSupabaseAdminClient` below adapts the real service-role client.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { idsDoContatoEGemeos } from "@/lib/channels/contato-por-telefone";
import { SESSION_HEALTHY_STATUS } from "@/lib/agent-engine/edge/crm/session-watchdog";
import { MARCADOR_DE_RETENCAO, MARCADOR_DO_CANAL_RETIDO } from "@/lib/agent-engine/queue/queue";
import { portaDaAplicacao } from "@/lib/db";
import { logger } from "@/lib/logger";
import { traduzir } from "@/lib/i18n/dicionario";
import { instanteDoBanco } from "@/lib/tempo/agora";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { IDIOMA_PADRAO, normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";

import { flowGraphSchema, type FlowGraph, type FlowNode, type ReplySaveTo } from "./graph-schema";
import { TETO_DE_PASSOS_DO_MOTOR } from "./custo-no-motor";
import { enviosJaFeitos, redacoesDoPasso, redacoesNaOrdemDaVez } from "./variacoes-do-passo";
import {
  ACTION_RECHECK_MS,
  BACKOFF_MS,
  ehConfirmacao,
  latestRepeatIndex,
  occupancyEventCount,
  pisoDoInboundDaEspera,
  esperaDoEnvioNaFila,
  rechecksOciososDaAcao,
  turnoDaAcaoDescartado,
  actionTurnCompleted,
  processNode,
  repeatTakenFromEvents,
  repeatTotalFromEvents,
  resolveWaitPhase,
  inboundEContinuacaoDaClassificacao,
  selectEdge,
  ultimoDesfechoDe,
  type EnrollmentEventRef,
  type EnrollmentOutcome,
  type EnrollmentRow,
  type EnrollmentStatus,
  type LeadFacts,
  type NodeResult,
  type TurnoDeEnvioPendente,
} from "./node-handlers";
import { coletarEsperasAdaptativas, type EsperaAdaptativa, type TimingPlan } from "./timing-plan";
import {
  avisoDeRecuperacaoEsgotada,
  type AvisoRecuperacaoEsgotada,
} from "./no-show-recuperacao-esgotada";
import { interpolarDestino, persistirRespostaFollowupSupabase } from "./persistir-resposta";
import { funilUnicoDasEtapas, idsDeEtapaCitados } from "./etapas-citadas";
import { desvioAntesDoEnvio } from "./condicao-antes-do-envio";
import { etiquetasDoLead } from "./etiquetas-do-lead";
import { criarTarefaInterna as criarTarefaNoCrm } from "@/lib/tarefas/criar-tarefa";
import { ORIGEM_FLUXO_DE_FOLLOWUP } from "@/lib/tarefas/vocabulario-de-origem";
import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { getAction } from "@/lib/automation/actions";
// Efeito de import: registra a ação `add_tag` no MESMO mapa que o motor de
// automação usa. A tag do follow-up é a tag da automação — não uma segunda.
import "@/lib/automation/actions/add-tag";
import { renderizarTextoDeFollowup } from "@/lib/automation/texto-do-followup";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { quandoDoRetornoVivo, reavaliarDepoisDoRetorno } from "./retorno-segura-o-fluxo";
import { triggerConfigSchema } from "./api-schemas";

// O teto de ticks do relógio. O número mora em `custo-no-motor.ts` porque a
// publicação também precisa dele (#2965): contar o caminho linear pelos mesmos
// ticks que o motor gasta é o que impede um fluxo de publicar e morrer no meio.
const MAX_STEPS = TETO_DE_PASSOS_DO_MOTOR;
const CLAIM_LEASE_SECONDS = 120;
const DEFAULT_CLAIM_LIMIT = 20;
const MAX_ERROR_LEN = 300;

export interface EnrollmentPatch {
  status?: EnrollmentStatus;
  current_node_id?: string;
  next_eval_at?: string | null;
  claimed_until?: string | null;
  attempts?: number;
  last_error?: string | null;
  steps_taken?: number;
  outcome?: EnrollmentOutcome | null;
  cancel_reason?: string | null;
  completed_at?: string | null;
  updated_at?: string;
  /** Plano de tempo decidido no acionamento (migration 0144) — escrito uma vez, pela ponte. */
  timing_plan?: TimingPlan;
}

export interface FollowupJobRequest {
  organization_id: string;
  contact_id: string;
  payload: {
    service_boundary?: ServiceBoundary | null;
    followup_enrollment_id: string;
    node_id: string;
    source_step_key?: string;
    purpose: "send_message" | "classify" | "plan_timing";
    /** action (mode 'ai_message') — Task 5.1: repassado ao turno pra virar o bloco de orientação. */
    prompt_hint?: string;
    /**
     * action (mode 'ai_message') — modelo APROVADO do canal (`meta_templates.id`) que
     * sai no lugar da IA quando a janela de 24 h da conversa já fechou. Sem ele, fora
     * da janela o canal recusa o texto livre e o passo não manda nada.
     */
    fallback_template_id?: string;
    /** action (mode 'text') — corpo pronto; o turno envia sem chamar o modelo. */
    fixed_body?: string;
    /**
     * action (mode 'text') — #4429: as redações do MESMO passo, na ordem da vez
     * (a preferida primeiro, que é o `fixed_body`). O turno escolhe entre elas
     * com a janela de repetição na mão, na hora do envio. Ausente = uma redação
     * só (o passo de hoje e todo job já enfileirado), e aí nada muda.
     */
    fixed_variacoes?: string[];
    /**
     * action (mode 'text') — #2734/#2972: mídia OPCIONAL (imagem, vídeo, áudio ou
     * documento) por URL. Presente,
     * o `fixed_body` vira a LEGENDA. O envio reusa o caminho de mídia do Inbox e das
     * campanhas (`sendMessageHandler`), nos dois caminhos que mandam o texto fixo.
     */
    fixed_media_url?: string;
    /**
     * #5277 (item 1) — o arquivo subido PELA TELA do passo, como caminho do
     * bucket privado (`{org}/followups/<uuid>.<ext>`). Vai no job como
     * REFERÊNCIA, nunca como URL assinada: a espera de um follow-up é de dias, e
     * a assinatura morreria antes do disparo. Quem assina é o envio
     * (`resolverMidiaDoPasso`). Ausente nos jobs já enfileirados e no passo só
     * com `media_url` — os dois seguem como antes.
     */
    fixed_media_storage_path?: string;
    /**
     * COMO o anexo do passo aparece no WhatsApp (figurinha ou nota de vídeo). Vai
     * só quando o passo tem anexo E a escolha; quem aplica é o envio
     * (`aplicarEnviarComo`), que conhece o tipo do arquivo resolvido.
     */
    fixed_enviar_como?: EnviarComo;
    /**
     * action (mode 'template') — id em `message_templates` (texto pronto) OU em
     * `meta_templates` (modelo aprovado do canal, o único que sai com a janela de 24 h
     * fechada). O turno resolve qual dos dois é e envia sem modelo de IA.
     */
    template_id?: string;
    /** action mode `template` — de onde sai cada variável do modelo aprovado. */
    template_values?: VariaveisDoModelo;
    volta_index?: number;
    volta_total?: number;
    /** ai_classify — Task 5.1: classes possíveis + dica opcional pro classificador. */
    classes?: string[];
    hint?: string;
    /** trigger (purpose 'plan_timing'): TODAS as esperas adaptativas do fluxo, com o
     *  intervalo e a orientação de cada uma. O planejador precisa ver a sequência
     *  inteira — decidir bem a 1ª espera e mal a 3ª não é um plano. */
    waits?: EsperaAdaptativa[];
  };
}

/** DB surface the engine needs — see file header for why this isn't `SupabaseClient` directly. */
export interface AdminClient {
  assertServiceBoundary?(enrollment: EnrollmentRow): Promise<void>;
  assertAgenda?(enrollment:EnrollmentRow):Promise<void>;
  /**
   * Até quando um retorno agendado segura esta inscrição (ISO), ou `null` quando
   * nada a segura. Só fluxo de silêncio — ver `retorno-segura-o-fluxo.ts`.
   */
  retornoQueSeguraOFluxo?(enrollment: EnrollmentRow): Promise<string | null>;
  /** O evento que encerrou a cobrança desta inscrição, ou `null` enquanto ela está em aberto. */
  cobrancaEncerrada?(enrollment: EnrollmentRow): Promise<string | null>;
  /**
   * O turno de envio desta inscrição, neste nó, que ainda está `pending` na fila;
   * `null` quando não há (#7201). Opcional como os demais: sem ele o motor conta
   * toda rechecagem como ociosa, que é o comportamento de antes.
   */
  turnoDeEnvioPendente?(enrollment: EnrollmentRow): Promise<TurnoDeEnvioPendente | null>;
  claimDueEnrollments(limit: number, leaseSeconds: number): Promise<EnrollmentRow[]>;
  loadFlowGraph(orgId: string, versionId: string): Promise<FlowGraph | null>;
  /**
   * `pipelineId` recorta a oportunidade ao funil do fluxo — ver
   * `funilUnicoDasEtapas` (`etapas-citadas.ts`) para o defeito que ele fecha.
   * Ausente/`null` = o comportamento de antes (o card de `updated_at` mais
   * recente, de qualquer funil), que é o que todo falso de teste exercita.
   */
  loadLeadFacts(orgId: string, contactId: string, pipelineId?: string | null): Promise<{
    lead_stage: string | null;
    /**
     * As duas caixas de marcador, unidas — ver `etiquetas-do-lead.ts` (#4586).
     * A condição «Etiqueta do contato» pergunta à etiqueta do NEGÓCIO e à do
     * CONTATO, porque a campanha de prospecção só grava a do contato.
     */
    tags: string[];
    /**
     * A nota de chance de compra e a faixa (`crm_lead_scores`, pelo `lead_id`).
     * Opcionais no adaptador para não quebrar quem já implementa: ausente é
     * "lead sem nota", e a condição responde `false` (`condicao-por-nota.ts`).
     */
    ai_probability?: number | null;
    ai_probability_band?: FaixaDaNota | null;
    /**
     * #5350 — o motivo da perda do negócio (`crm_leads.lost_reason`), para a
     * condição «Motivo da perda». `null` = aberto ou perdido sem motivo.
     * Opcional no adaptador de teste: ausente é ausência, e o motor responde
     * `false` em vez de inventar motivo.
     */
    lost_reason?: string | null;
    contact_name?: string | null;
    custom_fields?: Record<string, unknown>;
  }>;
  /**
   * Os `pipeline_id` das etapas citadas pelo grafo, para `funilUnicoDasEtapas`
   * eleger um. Opcional como os demais avisos deste adaptador: sem ele o motor
   * não recorta por funil e segue como antes.
   */
  loadFunisDasEtapas?(orgId: string, stageIds: string[]): Promise<(string | null)[]>;
  /**
   * Fuso da organização, para a condição por DATA comparar dia de calendário
   * (`condicao-por-data.ts`). Opcional, e só consultado quando o grafo tem
   * regra de data; ausente cai no padrão do produto — nunca lança, porque um
   * fuso faltando não pode derrubar o tick.
   */
  loadFusoDaOrganizacao?(orgId: string): Promise<string | null>;
  loadEnrollmentEvents(enrollmentId: string): Promise<EnrollmentEventRef[]>;
  /**
   * #2528 — o contexto `{ contact, lead }` do render das mensagens de follow-up
   * (`lib/automation/template.ts`). Opcional como os demais avisos deste
   * adaptador: adapter que não implementa manda o texto com as marcações como
   * estavam (comportamento de antes da correção) — NUNCA com marcação vazia
   * no lugar, que seria pior que a marcação crua.
   */
  loadRenderContext?(orgId: string, contactId: string): Promise<Record<string, unknown> | null>;
  /** Latest inbound `messages.body` for the contact (optionally scoped to the enrollment conversation). */
  loadLastInboundBody(
    orgId: string,
    contactId: string,
    conversationId: string | null,
    /** Só mensagens deste instante em diante — senão o SIM da pergunta anterior casa no próximo `match_reply`. */
    naoAntesDe?: string | null,
  ): Promise<string | null>;
  /** Inserts the step's audit event; `inserted:false` means idempotency_key already existed (23505 replay). */
  insertEnrollmentEvent(event: {
    organization_id: string;
    enrollment_id: string;
    node_id: string;
    event_type: string;
    payload: Record<string, unknown>;
    idempotency_key: string;
  }): Promise<{ inserted: boolean }>;
  applyEnrollmentStep?(id:string,orgId:string,patch:EnrollmentPatch,event:{job_claim?:JobClaim;job_id?:string;node_id:string;event_type:string;payload:Record<string,unknown>;idempotency_key:string}):Promise<void>;
  updateEnrollment(id: string, orgId: string, patch: EnrollmentPatch): Promise<void>;
  loadFlowPointerName(orgId: string, pointerId: string): Promise<string | null>;
  /**
   * O `organizations.locale` cru, para o aviso da Central nascer no idioma da
   * organização (a Central mostra o texto como foi gravado). Opcional: sem ele,
   * ou se falhar, o aviso sai em português — exatamente o texto de antes.
   */
  loadOrgLocale?(orgId: string): Promise<string | null>;
  insertDeadInboxItem(item: { organization_id: string; title: string; body: string; ref_id: string }): Promise<void>;
  /**
   * Nó `internal_task` (#1540): grava a tarefa no CRM para o contato da
   * inscrição. Opcional como os demais avisos deste adaptador — só a produção
   * e os testes que exercitam o nó precisam dela; omitida, o nó AVANÇA sem
   * criar tarefa (nunca trava o tick), e é isso que um teste de engine puro
   * deve poder observar.
   */
  criarTarefaInterna?(item: {
    organization_id: string;
    contact_id: string;
    enrollment_id: string;
    /**
     * O nó `internal_task` que criou a tarefa (#5345). Vai para
     * `crm_tasks.followup_node_id`, ao lado da inscrição: é a chave que a
     * condição `task_status` consulta para saber se A TAREFA DESTE NÓ foi concluída.
     */
    node_id: string;
    /** O config do nó, já validado pelo `flowGraphSchema.parse`. */
    config: Extract<FlowNode, { type: "internal_task" }>["config"];
  }): Promise<void>;
  /**
   * Os status das tarefas que ESTE fluxo criou, por id do nó `internal_task`
   * (#5345). Opcional, como os demais avisos deste adaptador: sem ele a
   * condição `task_status` responde FALSO (não medido não autoriza envio), e o
   * tick roda igual. Só é chamado quando o grafo pergunta.
   */
  loadTarefasDoFluxo?(orgId: string, enrollmentId: string): Promise<Record<string, string>>;
  /**
   * Nó `move_lead` (#2065): move o card para outra etapa. Mesma razão de
   * `criarTarefaInterna` — opcional, o tick nunca trava; omitida, o nó AVANÇA
   * sem mover (é o que um teste de engine puro observa) e a produção grava
   * pelo `moveLeadHandler` da casa.
   */
  moverLeadNoFunil?(item: {
    organization_id: string;
    contact_id: string;
    enrollment_id: string;
    config: Extract<FlowNode, { type: "move_lead" }>["config"];
  }): Promise<void>;
  /**
   * Nó `edit_lead_tag` (#2065): merge idempotente de tags no lead — a MESMA
   * `add_tag` do motor de automação. Opcional pelas mesmas razões acima.
   */
  editarTagDoLead?(item: {
    organization_id: string;
    contact_id: string;
    enrollment_id: string;
    config: Extract<FlowNode, { type: "edit_lead_tag" }>["config"];
  }): Promise<void>;
  /**
   * Régua de recuperação de falta esgotada sem resposta — abre um item na
   * Central referenciando o COMPROMISSO. Opcional: só a produção precisa; os
   * adaptadores de teste que não exercitam no-show podem omitir. Ver
   * `no-show-recuperacao-esgotada.ts`.
   */
  abrirAvisoRecuperacaoEsgotada?(item: AvisoRecuperacaoEsgotada): Promise<void>;
  persistirRespostaFollowup(input: {
    organization_id: string;
    contact_id: string;
    save_to: ReplySaveTo;
    value: string;
  }): Promise<void>;
}

export interface TickDeps {
  db: AdminClient;
  clock: () => Date;
  enqueueJob: (job: FollowupJobRequest) => Promise<void>;
}

export interface TickSummary {
  /**
   * Distingue "o claim falhou" de "nada vencido" — os dois produzem
   * `claimed: 0`, e sem esta marca o segundo esconde o primeiro para sempre.
   */
  claim_falhou?: boolean;
  claimed: number;
  advanced: number;
  scheduled: number;
  failed: number;
  dead: number;
}

/**
 * O contato já tem OUTRA inscrição viva: o patch que levaria esta a um status
 * que ocupa vaga foi recusado por `idx_followup_enrollments_one_live`.
 *
 * Tipado para não cair no caminho de falha genérico. O caso que o motiva: a
 * espera `immune_to_reply` põe a inscrição em `dormente`, que por construção NÃO
 * ocupa a vaga — então outro fluxo pode, legitimamente, entrar no contato
 * enquanto ela dorme (medido: a etapa mudou 43 min depois e o "respondeu e
 * sumiu" inscreveu). No despertar, o `advance` grava `status: 'active'`, o
 * índice recusa, e o genérico repetia com backoff até `dead`, com o aviso de
 * INCIDENTE "Um fluxo de follow-up parou de tentar … duplicate key" na Central —
 * para um estado que o próprio desenho do `dormente` produz.
 *
 * O tipo existe para o motor poder ADIAR em vez de falhar: enquanto a inscrição
 * dorme, a vaga do contato é de quem chegou primeiro — e voltar depois é
 * direito dela, não uma falha.
 */
export class VagaDoContatoOcupadaError extends Error {
  constructor() {
    super("vaga_do_contato_ocupada");
    this.name = "VagaDoContatoOcupadaError";
  }
}

/**
 * Converte o erro do `fn_followup_patch` no erro que o motor sabe tratar.
 * Só o 23505 do índice de vaga vira `VagaDoContatoOcupadaError`: outro 23505
 * (outro índice único) continua erro comum, porque cada índice guarda uma regra
 * diferente e não há razão para supor que todos se resolvam adiando.
 */
export function erroDoPatch(error: { code?: string; message: string }): Error {
  if (error.code === "23505" && error.message.includes("idx_followup_enrollments_one_live")) {
    return new VagaDoContatoOcupadaError();
  }
  return new Error(error.message);
}

/**
 * De quanto em quanto a dormente volta a tentar enquanto a vaga do contato está
 * ocupada por outro acompanhamento: 1 hora.
 */
export const INTERVALO_DA_VAGA_OCUPADA_MS = 60 * 60 * 1000;

/**
 * Até quando a dormente espera a vaga: 7 dias. Passado o limite a inscrição
 * desiste — COM aviso na Central, porque um cancelamento calado é a forma mais
 * cara de perder um retorno.
 */
export const LIMITE_DA_VAGA_OCUPADA_MS = 7 * 24 * 60 * 60 * 1000;

/** O motivo gravado quando a espera pela vaga estoura o limite. */
export const MOTIVO_DA_VAGA_OCUPADA_DEMAIS = "Outro acompanhamento ocupou o contato por 7 dias";

function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // last_error nunca carrega PII — mensagens são strings de código controladas
  // pelo próprio engine; o truncamento é só cinto de segurança contra erro
  // inesperado de driver/DB verboso.
  return raw.slice(0, MAX_ERROR_LEN);
}

function eventTypeFor(result: NodeResult): string {
  switch (result.kind) {
    case "advance":
      // O trigger desistiu de esperar o plano de tempo. Evento PRÓPRIO porque a
      // consequência é visível pro operador (as esperas do fluxo saem no máximo);
      // enterrá-lo como mais um `node_advanced` esconderia o motivo.
      return result.reason === "plan_timeout" ? "timing_plan_desistido" : "node_advanced";
    case "wait":
      return "wait_started";
    case "enqueue_turn":
      return result.purpose === "classify" ? "classify_enqueued" : "turn_enqueued";
    case "recheck":
      return "action_recheck";
    case "complete":
      return "flow_completed";
    // `dead`/`fail` never reach the event-insert (handled at the top of applyResult) — cases
    // present only for switch exhaustiveness, mirroring how `fail` is already listed here.
    case "dead":
      return "flow_dead";
    case "fail":
      return "node_failed";
  }
}

function eventPayload(result: NodeResult): Record<string, unknown> {
  switch (result.kind) {
    case "advance":
      return {
        next_node_id: result.next_node_id,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
        ...(result.repeat !== undefined
          ? { repeat_index: result.repeat.index, repeat_total: result.repeat.total }
          : {}),
        ...(result.class !== undefined ? { class: result.class } : {}),
      };
    case "wait":
      return {
        next_eval_at: result.next_eval_at.toISOString(),
        ...(result.wake_status !== undefined ? { wake_status: result.wake_status } : {}),
      };
    case "recheck":
      return { next_eval_at: result.next_eval_at.toISOString() };
    case "enqueue_turn":
      return { purpose: result.purpose, wake_status: result.wake_status };
    case "complete":
      return { outcome: result.outcome, cancel_reason: result.cancel_reason ?? null };
    case "dead":
      return { reason: result.reason };
    case "fail":
      return { error: result.error };
  }
}

/**
 * O texto do passo com `{{volta}}`/`{{voltas}}` — e, quando o chamador manda o
 * contexto do contato e do negócio (#2528), com `{{nome}}`, `{{primeiro_nome}}`,
 * `{{contact.*}}` e `{{lead.*}}` pelo MESMO renderizador das automações.
 *
 * `contexto` fica opcional de propósito: `prompt_hint` (modo `ai_message`) é
 * orientação pro MODELO, não texto pro cliente, e segue só com a volta.
 * Sem contexto o comportamento é o de antes — marcação literais.
 *
 * A ordem não é livre: a volta entra PRIMEIRO, senão o render de CRM apagaria
 * `{{volta}}` (não é campo de contato nem de negócio).
 */
function interpolarVolta(
  texto: string,
  events: EnrollmentEventRef[],
  contexto?: Record<string, unknown> | null,
): string {
  const volta = latestRepeatIndex(events);
  const comVolta = volta
    ? texto.replaceAll("{{volta}}", String(volta.index)).replaceAll("{{voltas}}", String(volta.total))
    : texto;
  return contexto ? renderizarTextoDeFollowup(comVolta, contexto) : comVolta;
}

/**
 * Campos extras do payload do job por tipo de nó (Task 5.1) — o turno do
 * agent-engine precisa da orientação do PRÓPRIO nó pinado (prompt_hint da
 * action, classes/hint do ai_classify, guidance do wait smart) pra saber o que
 * fazer; sem isso o job só teria os 3 campos genéricos (enrollment/node/purpose).
 */
function turnPayloadExtras(
  node: FlowNode,
  smartWaits: EsperaAdaptativa[],
  events: EnrollmentEventRef[] = [],
  contexto?: Record<string, unknown> | null,
  /** #4429 — o contato, semente estável do ponto de partida da rotação. */
  semente?: string,
): Partial<FollowupJobRequest["payload"]> {
  if (node.type === "action" && node.config.mode === "ai_message") {
    return {
      prompt_hint: interpolarVolta(node.config.prompt_hint, events),
      ...(node.config.fallback_template_id ? { fallback_template_id: node.config.fallback_template_id } : {}),
    };
  }
  if (node.type === "action" && node.config.mode === "text") {
    // #4429 — QUAL REDAÇÃO SAI, ESCOLHIDO AQUI. O texto do passo deixou de ser
    // um só: `variacoes` guarda outras redações do MESMO passo e a rotação anda
    // um passo por mensagem já enviada nesta inscrição (`enviosJaFeitos`), com
    // ponto de partida no hash do contato. Passo com uma redação só — o de
    // hoje, e todo grafo já publicado — cai em `redacoes[0]`, que é o `body`:
    // nenhuma diferença byte a byte no que sai.
    const redacoes = redacoesDoPasso(node.config);
    // A LISTA inteira vai no job, na ordem da vez (a preferida primeiro). O
    // turno escolhe com a JANELA na mão — ela só está fresca na hora do envio, e
    // é lá que vive o gate que mede (#4429, segunda metade). A escolha daqui
    // segue sendo a da rotação: `ordem[0]` é, byte a byte, o `fixed_body` de
    // antes, e é ele que sai quando a janela não pressiona nenhuma redação.
    const ordem = redacoesNaOrdemDaVez(redacoes, semente ?? "", enviosJaFeitos(events));
    return {
      fixed_body: interpolarVolta(ordem[0]!, events, contexto),
      ...(ordem.length > 1
        ? { fixed_variacoes: ordem.map((redacao) => interpolarVolta(redacao, events, contexto)) }
        : {}),
      ...(node.config.media_url ? { fixed_media_url: node.config.media_url } : {}),
      // #5277 — o arquivo subido na tela vai como CAMINHO: quem assina é o envio.
      ...(node.config.media_storage_path
        ? { fixed_media_storage_path: node.config.media_storage_path }
        : {}),
      ...(node.config.enviar_como && (node.config.media_url || node.config.media_storage_path)
        ? { fixed_enviar_como: node.config.enviar_como }
        : {}),
    };
  }
  if (node.type === "action" && node.config.mode === "template") {
    const volta = latestRepeatIndex(events);
    return {
      template_id: node.config.template_id,
      ...(node.config.template_values ? { template_values: node.config.template_values } : {}),
      ...(volta ? { volta_index: volta.index, volta_total: volta.total } : {}),
    };
  }
  if (node.type === "ai_classify") {
    return { classes: node.config.classes, ...(node.config.hint !== undefined ? { hint: node.config.hint } : {}) };
  }
  if (node.type === "trigger") {
    // As esperas vêm do GRAFO PINADO, não do nó — o trigger não as conhece, e é
    // o grafo que manda (o payload do modelo nunca decide o intervalo).
    return { waits: smartWaits };
  }
  return {};
}

/** O idioma do aviso da Central. Nunca lança: aviso em português é melhor que aviso nenhum. */
async function idiomaDoAvisoDoFluxo(db: AdminClient, orgId: string): Promise<Idioma> {
  if (!db.loadOrgLocale) return IDIOMA_PADRAO;
  try {
    return normalizarIdioma(await db.loadOrgLocale(orgId));
  } catch {
    return IDIOMA_PADRAO;
  }
}

async function markDead(
  db: AdminClient,
  clock: () => Date,
  enrollment: EnrollmentRow,
  reason: string,
  attempts?: number,
): Promise<void> {
  const sanitized = errorMessage(reason);

  // Ordem deliberada: inbox ANTES do status='dead'. Se cair no meio (crash /
  // DB soluço entre as duas escritas), o enrollment continua com status
  // active/waiting_reply — ainda claimable — então um tick futuro re-executa
  // markDead do zero. Pior caso é um item de inbox duplicado (visível, o
  // usuário só vê o aviso 2x); a ordem inversa arriscaria o pior caso real:
  // status='dead' gravado e o aviso NUNCA sair — enrollment morto em
  // silêncio. Duplicata visível > perda silenciosa.
  const flowName = (await db.loadFlowPointerName(enrollment.organization_id, enrollment.pointer_id)) ?? enrollment.pointer_id;
  const idioma = await idiomaDoAvisoDoFluxo(db, enrollment.organization_id);
  await db.insertDeadInboxItem({
    organization_id: enrollment.organization_id,
    title: traduzir("Um fluxo de follow-up parou de tentar", idioma),
    body: preencher(traduzir('O fluxo "{fluxo}" (enrollment {enrollment}) foi marcado como "dead": {motivo}', idioma), {
      fluxo: flowName,
      enrollment: enrollment.id,
      motivo: sanitized,
    }),
    ref_id: enrollment.id,
  });

  await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
    ...(attempts !== undefined ? { attempts } : {}),
    status: "dead",
    cancel_reason: sanitized,
    last_error: sanitized,
    next_eval_at: null,
    claimed_until: null,
    completed_at: clock().toISOString(),
    updated_at: clock().toISOString(),
  });
}

async function applyHandlerFailure(
  deps: Pick<TickDeps, "db" | "clock">,
  enrollment: EnrollmentRow,
  rawError: string,
  summary: TickSummary,
): Promise<void> {
  const { db, clock } = deps;
  summary.failed++;

  const attempts = enrollment.attempts + 1;
  if (attempts > enrollment.max_attempts) {
    await markDead(db, clock, enrollment, rawError, attempts);
    summary.dead++;
    return;
  }

  const backoffMs = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]!;
  await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
    attempts,
    last_error: errorMessage(rawError),
    next_eval_at: new Date(clock().getTime() + backoffMs).toISOString(),
    claimed_until: null,
    updated_at: clock().toISOString(),
  });
}

/**
 * O instante em que a espera pela vaga começou.
 *
 * Quem sabe é o EVENTO: o `desde` do primeiro adiamento é o começo da espera.
 * Evento sem `desde` legível (ou evento que sumiu) é tratado como espera
 * começando AGORA — assim um registro malformado adia em vez de desistir.
 */
function isoDoAdiamento(evento: EnrollmentEventRef | undefined, agora: Date): string {
  const desde = evento?.payload?.desde;
  if (typeof desde === "string" && !Number.isNaN(Date.parse(desde))) return desde;
  return agora.toISOString();
}

/**
 * A dormente acordou e outra inscrição já ocupa a vaga do contato: ela ADIA.
 *
 * Ceder a vaga seria jogar fora o retorno exatamente no caso para o qual a
 * espera "imune à resposta" tirou a inscrição da vaga: a cliente fala com o
 * estúdio várias vezes no período, e o retorno é para depois — "falar não é
 * motivo para antecipar nem para desistir do retorno". Adiar custa uma hora de
 * espera e devolve a chance.
 *
 * A inscrição CONTINUA `dormente`: não gasta tentativa, não mexe no
 * `last_error` e não abre item na Central — nada quebrou, e o aviso de
 * incidente é exatamente o ruído que isto elimina. Um evento na trilha conta a
 * espera (só o primeiro: a chave é a trava, e o insert repetido é ignorado).
 *
 * O limite de 7 dias é o anti-morte: se o outro acompanhamento nunca terminar
 * (pausado à mão, por exemplo), a espera não vira silêncio — a inscrição
 * desiste COM aviso na Central, no mesmo padrão da fronteira vencida.
 */
async function adiarPelaVagaOcupada(
  deps: Pick<TickDeps, "db" | "clock">,
  enrollment: EnrollmentRow,
): Promise<void> {
  const { db, clock } = deps;
  const agora = clock();
  const chave = `${enrollment.current_node_id}:${enrollment.steps_taken}:vaga_ocupada`;
  const reavaliarEm = new Date(agora.getTime() + INTERVALO_DA_VAGA_OCUPADA_MS);

  // O `desde` mora no EVENTO, não no banco: quem mede a espera é a trilha, e
  // ela é a única que sabe desde quando a espera começou.
  const eventos = await db.loadEnrollmentEvents(enrollment.id);
  const anterior = eventos.find(
    (e) => e.node_id === enrollment.current_node_id && e.idempotency_key === chave,
  );
  const desdeISO = isoDoAdiamento(anterior, agora);
  const esperouMs = agora.getTime() - Date.parse(desdeISO);

  if (esperouMs >= LIMITE_DA_VAGA_OCUPADA_MS) {
    // ⚠️ A ESPERA LONGA MORRE AQUI, E NÃO PODE MORRER CALADA.
    //
    // Mesma doutrina da fronteira vencida (`processEnrollment`): a dormente
    // que espera a vaga além do limite é uma espera que NINGUÉM vai fechar, e
    // um cancelamento sem aviso é a forma mais cara de perder um retorno.
    const nome =
      (await db.loadFlowPointerName(enrollment.organization_id, enrollment.pointer_id)) ??
      enrollment.pointer_id;
    const idioma = await idiomaDoAvisoDoFluxo(db, enrollment.organization_id);
    await db.insertDeadInboxItem({
      organization_id: enrollment.organization_id,
      title: traduzir("Um retorno programado não pôde ser enviado", idioma),
      body: preencher(
        traduzir(
          'O fluxo "{fluxo}" esperou 7 dias o outro acompanhamento deste contato terminar, e o envio foi cancelado (enrollment {enrollment}). Fale com o contato por outro caminho se ainda fizer sentido.',
          idioma,
        ),
        { fluxo: nome, enrollment: enrollment.id },
      ),
      ref_id: enrollment.id,
    });
    await db.insertEnrollmentEvent({
      organization_id: enrollment.organization_id,
      enrollment_id: enrollment.id,
      node_id: enrollment.current_node_id,
      event_type: "gave_up_taken_slot",
      payload: { desde: desdeISO, reavaliar_em: reavaliarEm.toISOString() },
      idempotency_key: `${chave}:desistiu`,
    });
    await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
      status: "cancelled",
      cancel_reason: MOTIVO_DA_VAGA_OCUPADA_DEMAIS,
      next_eval_at: null,
      claimed_until: null,
      completed_at: agora.toISOString(),
      updated_at: agora.toISOString(),
    });
    return;
  }

  // O evento é o ÚNICO registro da espera. A chave é a trava: o insert repetido
  // é ignorado, então o segundo adiamento não repete a linha — e o `desde` que
  // ela carrega é o começo da espera, não a hora do último adiamento.
  await db.insertEnrollmentEvent({
    organization_id: enrollment.organization_id,
    enrollment_id: enrollment.id,
    node_id: enrollment.current_node_id,
    event_type: "waiting_for_taken_slot",
    payload: { desde: desdeISO, reavaliar_em: reavaliarEm.toISOString() },
    idempotency_key: chave,
  });
  await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
    next_eval_at: reavaliarEm.toISOString(),
    claimed_until: null,
    updated_at: agora.toISOString(),
  });
}

function tallyOutcome(result: NodeResult, summary: TickSummary): void {
  if (result.kind === "advance" || result.kind === "complete") {
    summary.advanced++;
  } else if (result.kind === "wait" || result.kind === "enqueue_turn" || result.kind === "recheck") {
    summary.scheduled++;
  }
}

async function applyResult(
  deps: TickDeps,
  enrollment: EnrollmentRow,
  node: FlowNode,
  result: NodeResult,
  summary: TickSummary,
  smartWaits: EsperaAdaptativa[] = [],
  events: EnrollmentEventRef[] = [],
  respostaParaGravar: string | null = null,
  contexto?: Record<string, unknown> | null,
): Promise<void> {
  const { db, clock, enqueueJob } = deps;
  await db.assertServiceBoundary?.(enrollment);

  if (result.kind === "fail") {
    await applyHandlerFailure(deps, enrollment, result.error, summary);
    return;
  }

  if (result.kind === "dead") {
    // Action dead-man: turn never completed after MAX_ACTION_RECHECKS. Reuse the shared
    // markDead path (status='dead' + agent_inbox_items kind 'followup_dead') — same as
    // max_steps/exhausted-backoff — so the operator sees exactly one dead-letter notice.
    await markDead(db, clock, enrollment, result.reason);
    summary.dead++;
    return;
  }

  const idemKey = `${node.id}:${enrollment.steps_taken}`;
  const wantedType = eventTypeFor(result);
  const { inserted } = await db.insertEnrollmentEvent({
    organization_id: enrollment.organization_id,
    enrollment_id: enrollment.id,
    node_id: node.id,
    event_type: wantedType,
    payload: eventPayload(result),
    idempotency_key: idemKey,
  });
  const isReplay = !inserted;

  // Nó `internal_task` (#1540): a tarefa nasce AQUI, depois do evento do passo
  // ter sido gravado — o idempotency_key é a trava. Sem `isReplay`, o tick que
  // reprocessa a inscrição criaria a segunda tarefa para o mesmo silêncio, e a
  // diferença não se vê na tela (é só mais uma linha na lista).
  if (result.kind === "advance" && !isReplay && node.type === "internal_task") {
    try {
      await db.criarTarefaInterna?.({
        organization_id: enrollment.organization_id,
        contact_id: enrollment.contact_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        config: node.config,
      });
    } catch (err) {
      // Falha de gravação não pode reverter o avanço (o enrollment avançaria
      // de novo no tick seguinte e tentaria a MESMA tarefa — a trava é o
      // evento, que já está gravado). O warn é o que o suporte lê.
      logger.warn("followup_internal_task_failed", {
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ── #2065: os dois nós de ACAO que não falam com o cliente ──────────────
  //
  // Mesma forma e MESMO motivo do `internal_task` acima: a escrita nasce DEPOIS
  // do evento do passo, porque o `idempotency_key` (`${nó}:${passo}`) é a trava
  // — um replay do tick não move o card duas vezes nem grava a tag duas vezes.
  // E, como ali, falha de gravação não reverteria o avanço: o enrollment já
  // avança e o warn é o que o suporte lê (o tick seguinte não tenta de novo, é
  // a trava do evento que impede).
  if (result.kind === "advance" && !isReplay && node.type === "move_lead") {
    try {
      await db.moverLeadNoFunil?.({
        organization_id: enrollment.organization_id,
        contact_id: enrollment.contact_id,
        enrollment_id: enrollment.id,
        config: node.config,
      });
    } catch (err) {
      logger.warn("followup_move_lead_failed", {
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        error: err instanceof Error ? err.message : String(err),
      });
      // A recusa vira linha na trilha da inscrição — quem montou o fluxo vê o
      // card parado onde o fluxo diz que andou. Chave própria (`:falha`) para o
      // replay não duplicar; o registro tem o próprio try/catch para nunca
      // derrubar o tick nem reverter o avanço.
      try {
        await db.insertEnrollmentEvent({
          organization_id: enrollment.organization_id,
          enrollment_id: enrollment.id,
          node_id: node.id,
          event_type: "move_lead_failed",
          payload: {
            error: err instanceof Error ? err.message : String(err),
            codigo: err instanceof ApiError ? err.code : null,
          },
          idempotency_key: `${idemKey}:falha`,
        });
      } catch (registroErr) {
        logger.warn("followup_move_lead_failed_event_failed", {
          organization_id: enrollment.organization_id,
          enrollment_id: enrollment.id,
          node_id: node.id,
          error: registroErr instanceof Error ? registroErr.message : String(registroErr),
        });
      }
    }
  }
  if (result.kind === "advance" && !isReplay && node.type === "edit_lead_tag") {
    try {
      await db.editarTagDoLead?.({
        organization_id: enrollment.organization_id,
        contact_id: enrollment.contact_id,
        enrollment_id: enrollment.id,
        config: node.config,
      });
    } catch (err) {
      logger.warn("followup_edit_lead_tag_failed", {
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Corrida clássica: completeTurn grava `action_sent` com a chave N:steps e
  // avança; um tick/inbound paralelo tenta `action_recheck` com a MESMA chave,
  // perde o insert (replay) e AINDA assim reescrevia current_node_id pro action.
  // Se o evento que já existe é de OUTRO tipo, não aplicar o patch deste result.
  if (isReplay) {
    const frescos = await db.loadEnrollmentEvents(enrollment.id);
    const prior = frescos.find((e) => e.idempotency_key === idemKey);
    if (prior?.event_type && prior.event_type !== wantedType) {
      // Evento do passo gravado; o update da inscrição pode ter se perdido.
      // `wait_started` é o irmão do `action_sent`: o insert ocupa `${nó}:${passo}`
      // e o tick seguinte (resposta do lead) tenta `node_advanced` com a MESMA
      // chave. Sem este resgate o match_reply fica preso para sempre — a
      // mensagem de resposta nunca é enfileirada.
      if (
        result.kind === "advance" &&
        (prior.event_type === "action_sent" || prior.event_type === "wait_started")
      ) {
        await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
          current_node_id: result.next_node_id,
          status: "active",
          next_eval_at: result.next_eval_at.toISOString(),
          steps_taken: enrollment.steps_taken + 1,
          claimed_until: null,
          updated_at: clock().toISOString(),
        });
        tallyOutcome(result, summary);
      }
      return;
    }
  }

  const patch: EnrollmentPatch = {
    steps_taken: enrollment.steps_taken + 1,
    claimed_until: null,
    updated_at: clock().toISOString(),
  };

  switch (result.kind) {
    case "advance":
      patch.current_node_id = result.next_node_id;
      patch.status = "active";
      patch.next_eval_at = result.next_eval_at.toISOString();
      break;
    case "wait":
      patch.current_node_id = enrollment.current_node_id;
      patch.status = result.wake_status ?? "active";
      patch.next_eval_at = result.next_eval_at.toISOString();
      break;
    case "recheck":
      // recheck = action turn in flight: stay on the node, stay active, look again after the
      // recheck delay. No enqueueJob (the whole point) — the in-flight turn owns the send.
      patch.current_node_id = enrollment.current_node_id;
      patch.status = "active";
      patch.next_eval_at = result.next_eval_at.toISOString();
      break;
    case "enqueue_turn": {
      patch.current_node_id = enrollment.current_node_id;
      patch.status = result.wake_status;
      // node.type narrado (union discriminada de FlowNode) — sem cast: dentro
      // do `if`, node.config já é o config do ai_classify de verdade.
      const graceMs =
        node.type === "ai_classify" || node.type === "match_reply"
          ? node.config.grace_timeout_ms
          : ACTION_RECHECK_MS;
      patch.next_eval_at = new Date(clock().getTime() + graceMs).toISOString();
      if (!isReplay) {
        await db.assertServiceBoundary?.(enrollment);
        await enqueueJob({
          organization_id: enrollment.organization_id,
          contact_id: enrollment.contact_id,
          payload: {
            service_boundary: enrollment.service_boundary ?? null,
            followup_enrollment_id: enrollment.id,
            node_id: node.id,
            source_step_key: idemKey,
            purpose: result.purpose,
            ...turnPayloadExtras(node, smartWaits, events, contexto, enrollment.contact_id),
            ...(result.fixed_body ? { fixed_body: result.fixed_body } : {}),
          },
        });
      }
      break;
    }
    case "complete":
      patch.current_node_id = enrollment.current_node_id;
      patch.status = "completed";
      patch.next_eval_at = null;
      patch.completed_at = clock().toISOString();
      patch.outcome = result.outcome;
      if (result.cancel_reason) patch.cancel_reason = result.cancel_reason;
      break;
  }

  // Aviso ANTES do `status='completed'`, mesma ordem (e mesma razão) de
  // `markDead`: se cair entre as duas escritas, o enrollment continua
  // claimable e um tick futuro re-executa `complete` → re-tenta o aviso (o
  // índice único da 0224 torna a repetição um no-op). A ordem inversa
  // arriscaria o aviso NUNCA sair.
  const avisoEsgotada = avisoDeRecuperacaoEsgotada(enrollment, result, isReplay);
  if (avisoEsgotada) {
    await db.abrirAvisoRecuperacaoEsgotada?.(avisoEsgotada);
  }

  await db.updateEnrollment(enrollment.id, enrollment.organization_id, patch);

  if (
    result.kind === "advance" &&
    !isReplay &&
    respostaParaGravar &&
    node.type === "match_reply" &&
    node.config.save_to &&
    (node.config.if_exists ?? "overwrite") !== "skip" &&
    !((node.config.if_exists ?? "overwrite") === "confirm" && ehConfirmacao(respostaParaGravar))
  ) {
    try {
      await db.assertServiceBoundary?.(enrollment);
      await db.persistirRespostaFollowup({
        organization_id: enrollment.organization_id,
        contact_id: enrollment.contact_id,
        save_to: interpolarDestino(node.config.save_to, events),
        value: respostaParaGravar,
      });
    } catch (err) {
      logger.warn("followup: gravar resposta falhou; o fluxo já avançou", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!isReplay) tallyOutcome(result, summary);
}

/**
 * Resposta do WhatsApp neste request — não espera claim/cron.
 * `inboundBody` é o texto desta mensagem (substitui nome já gravado na captação).
 */
export async function aplicarRespostaInbound(
  deps: TickDeps,
  enrollment: EnrollmentRow,
  inboundBody: string,
): Promise<void> {
  const summary: TickSummary = { claimed: 0, advanced: 0, scheduled: 0, failed: 0, dead: 0 };
  await processEnrollment(deps, enrollment, summary, inboundBody);
}

/** Um passo do grafo sem claim global — captação arranca o fluxo novo sem
 *  tratar `waiting_reply` de outro lead como timeout. */
export async function avancarEnrollmentAtivo(
  deps: TickDeps,
  enrollment: EnrollmentRow,
): Promise<void> {
  const summary: TickSummary = { claimed: 0, advanced: 0, scheduled: 0, failed: 0, dead: 0 };
  await processEnrollment(deps, enrollment, summary);
}

/**
 * O TEXTO DO MOTIVO, POR CAUSA. As duas guardas acima lançam o MESMO
 * `StaleServiceBoundaryError` — `assertServiceBoundary` quando o atendimento
 * fecha ou é substituído, `assertAgenda` quando a inscrição deixa de ser a
 * vigente daquele nó. Gravar "atendimento encerrado" para as duas faz a Central
 * contar uma história que a agenda não contou: `Motivo:` no dossiê precisa
 * distinguir as duas.
 */
const MOTIVO_DA_FRONTEIRA_VENCIDA = {
  curto: "Atendimento encerrado ou substituído",
  explica: "o atendimento que o originou foi encerrado ou substituído",
} as const;

const MOTIVO_DA_AGENDA_VENCIDA = {
  curto: "Agenda do acompanhamento vencida",
  explica: "a agenda do acompanhamento deixou de valer",
} as const;

async function processEnrollment(
  deps: TickDeps,
  enrollment: EnrollmentRow,
  summary: TickSummary,
  inboundBodyOverride?: string,
): Promise<void> {
  const { db, clock } = deps;
  // A cobrança manda antes de tudo: o evento do pagamento pode ter se perdido
  // (empresa suspensa) ou ainda estar na fila, e ninguém é cobrado do que já pagou.
  const encerrou = enrollment.recebimento_id ? await db.cobrancaEncerrada?.(enrollment) : null;
  if (encerrou) {
    const agora = clock().toISOString();
    await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
      status: "cancelled",
      outcome: encerrou === "pagamento.pago" ? "converted" : null,
      cancel_reason: encerrou.replace(".", "_"),
      next_eval_at: null,
      claimed_until: null,
      completed_at: agora,
    });
    await db.insertEnrollmentEvent({
      organization_id: enrollment.organization_id,
      enrollment_id: enrollment.id,
      node_id: enrollment.current_node_id,
      event_type: "cancelled_by_payment",
      payload: { recebimento_id: enrollment.recebimento_id, motivo: encerrou },
      idempotency_key: `cobranca-encerrada:${enrollment.id}`,
    });
    return;
  }
  // O despertar do `dormente` não é um efeito (nada é enviado aqui): a guarda
  // de agenda (`fn_appointment_enrollment_current`, que só aceita
  // `active`/`waiting_reply`) vetaria TODA inscrição dormente na hora do
  // disparo. A guarda volta a valer nos efeitos, que a repetem com o status já
  // `active` — ver `enviar-texto-fixo.ts`, `turn-bridge.ts` e `send-message.ts`.
  // A fronteira continua valendo para o dormente: atendimento fechado cancela
  // com aviso na Central, como antes.
  // Qual das duas guardas recusou. As DUAS lançam `StaleServiceBoundaryError`, e
  // o motivo gravado tem de nomear a verdadeira — chamar de "atendimento
  // encerrado" o que a AGENDA recusou é a mentira que a Central não pode ter.
  let guarda: "fronteira" | "agenda" = "fronteira";
  try {
    await db.assertServiceBoundary?.(enrollment);
    if (enrollment.status !== "dormente") {
      guarda = "agenda";
      try {
        await db.assertAgenda?.(enrollment);
      } catch (agendaErr) {
        // #3813 — escolha do FLUXO em `nao_enviar`: a agenda não segura o PASSO.
        // Quem pula é o ENVIO, que registra `skipped` com o motivo lá na frente
        // (`followup-turn.ts`). Reagendar aqui (como o `adiar` faz) mandaria a
        // mensagem depois do compromisso — o oposto do que a escolha pediu — e
        // tratar como fronteira vencida cancelaria o acompanhamento inteiro.
        // A guarda de MOEDA (`fn_appointment_enrollment_current`) não é escolha
        // e continua valendo: só o pulo por compromisso chega como
        // `AgendaPuladoError`.
        if (!(agendaErr instanceof AgendaPuladoError)) throw agendaErr;
      }
    }
  } catch (error) {
    if(error instanceof AgendaDeferredError){
      if(error.protection.motivo === "leitura_indisponivel") throw error;
      await db.updateEnrollment(enrollment.id,enrollment.organization_id,{next_eval_at:error.protection.reavaliar_em,claimed_until:null,last_error:error.message});
      return;
    }
    if (!(error instanceof StaleServiceBoundaryError)) throw error;
    // ⚠️ A ESPERA LONGA MORRE AQUI, E NÃO PODE MORRER CALADA.
    //
    // A fronteira é congelada quando a inscrição nasce, e fica stale quando a
    // conversa fecha, a demanda fecha ou `service_revision` muda — o que, num
    // retorno de semanas, é provável e é justamente o que caracteriza um
    // retorno: o atendimento que o originou ACABOU. Quem espera dias volta e
    // encontra a inscrição cancelada com um motivo que parece rotina.
    //
    // Reancorar aqui não é opção: `beginServiceAtOrigin` abre atendimento no
    // momento da INSCRIÇÃO (à mão ou pelo gatilho de evento — doc 478), nunca
    // para renovar a fronteira de uma inscrição que já existe; e fronteira nula
    // é recusada de propósito (`assertCurrentServiceBoundary`, e o teste que a
    // vigia). Reancorar no tick seria outra decisão; até lá, o dever é tornar a
    // perda VISÍVEL — um acompanhamento que some sem aviso é a ilha que a
    // doutrina proíbe.
    // O MOTIVO NOMEIA A CAUSA (as duas guardas lançam o MESMO erro). Para o
    // `dormente` o ramo abaixo só alcança a FRONTEIRA — a guarda de agenda é
    // pulada para ele, acima — mas a frase sai da mesma tabela, para que
    // reaproximar as duas guardas não faça o texto voltar a mentir.
    // #4191: a classificação do negócio cancela com o motivo DELA. Chamar de
    // "atendimento encerrado" uma cobrança barrada porque o card foi marcado
    // como não comercial é a mentira que a Central não pode ter.
    const causa =
      error instanceof FollowupNaoComercialError
        ? {
            curto: MOTIVO_DO_CANCELAMENTO_POR_CLASSIFICACAO,
            explica: "o negócio foi classificado como não comercial",
          }
        : guarda === "agenda"
          ? MOTIVO_DA_AGENDA_VENCIDA
          : MOTIVO_DA_FRONTEIRA_VENCIDA;
    if (enrollment.status === "dormente") {
      const nome =
        (await db.loadFlowPointerName(enrollment.organization_id, enrollment.pointer_id)) ??
        enrollment.pointer_id;
      const idioma = await idiomaDoAvisoDoFluxo(db, enrollment.organization_id);
      await db.insertDeadInboxItem({
        organization_id: enrollment.organization_id,
        title: traduzir("Um retorno programado não pôde ser enviado", idioma),
        body: preencher(
          traduzir(
            'O fluxo "{fluxo}" esperava a data do retorno, mas {causa} no meio da espera, e o envio foi cancelado (enrollment {enrollment}). Fale com o contato por outro caminho se ainda fizer sentido.',
            idioma,
          ),
          { fluxo: nome, causa: traduzir(causa.explica, idioma), enrollment: enrollment.id },
        ),
        ref_id: enrollment.id,
      });
    }
    await db.updateEnrollment(enrollment.id, enrollment.organization_id, { status: "cancelled", cancel_reason: causa.curto, claimed_until: null, completed_at: clock().toISOString() });
    return;
  }

  // O RETORNO AGENDADO FALA PRIMEIRO. Com um "te escrevo no dia 30" a caminho, o
  // fluxo de silêncio não insiste por cima: fica segurado até um dia depois do
  // retorno. Resposta do cliente passa (quem reage ao que ele disse não é
  // insistência) — e, no fluxo de silêncio, é o `cancel_on_reply` que decide.
  if (inboundBodyOverride === undefined) {
    const seguraAte = await db.retornoQueSeguraOFluxo?.(enrollment);
    if (seguraAte) {
      await db.insertEnrollmentEvent({
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: enrollment.current_node_id,
        event_type: "held_by_return",
        payload: { next_eval_at: seguraAte },
        idempotency_key: `${enrollment.current_node_id}:${enrollment.steps_taken}:retorno:${seguraAte}`,
      });
      await db.updateEnrollment(enrollment.id, enrollment.organization_id, { next_eval_at: seguraAte, claimed_until: null });
      return;
    }
  }


  if (enrollment.steps_taken > MAX_STEPS) {
    await markDead(db, clock, enrollment, "max_steps");
    summary.dead++;
    return;
  }

  const graph = await db.loadFlowGraph(enrollment.organization_id, enrollment.version_id);
  if (!graph) throw new Error("flow_version_not_found");

  const node = graph.nodes.find((n) => n.id === enrollment.current_node_id);
  if (!node) throw new Error("node_not_found");
  if (inboundBodyOverride !== undefined && node.type !== "match_reply" && node.type !== "wait") {
    return;
  }

  // O FUNIL DO FLUXO, antes dos fatos do lead. Só consulta quando o grafo
  // CITA etapa — fluxo que só manda mensagem não paga a leitura. Erro de banco
  // SOBE (o enrollment reentra com backoff): avaliar a condição contra o card
  // de outro funil é exatamente o defeito que isto conserta, e seria pior que
  // tentar de novo.
  const etapasDoGrafo = idsDeEtapaCitados(graph.nodes);
  const funilDoFluxo =
    etapasDoGrafo.length > 0 && db.loadFunisDasEtapas
      ? funilUnicoDasEtapas(await db.loadFunisDasEtapas(enrollment.organization_id, etapasDoGrafo))
      : null;
  const leadRow = await db.loadLeadFacts(
    enrollment.organization_id,
    enrollment.contact_id,
    funilDoFluxo,
  );
  // O FUSO só é lido quando o grafo PERGUNTA por data: comparar dia de
  // calendário em UTC adiantaria o disparo em três horas num fuso a oeste, e
  // disparar cedo é o dano que a regra de data existe para evitar.
  const temRegraDeData = graph.nodes.some(
    (n) => n.type === "condition" && n.config.checks.some((c) => c.field === "lead_date"),
  );
  // A espera com horário (`ate_o_horario`) também pergunta pelo relógio da
  // organização: "9h às 18h" sem fuso seria 9h às 18h em UTC — 6h às 15h em
  // São Paulo, e o toque sairia cedo demais, que é o que o horário impede.
  const temEsperaComHorario = graph.nodes.some(
    (n) => n.type === "wait" && n.config.mode === "fixed" && n.config.ate_o_horario !== undefined,
  );
  // #5346 — a espera por data também pergunta pelo relógio da organização: o
  // alvo é o dia de calendário do campo, e meia-noite em UTC acordaria o
  // "retomar dia 02/12" três horas antes no fuso de Brasília.
  const temEsperaPorData = graph.nodes.some(
    (n) => n.type === "wait" && n.config.mode === "until_lead_date",
  );
  const fusoDaOrg =
    (temRegraDeData || temEsperaComHorario || temEsperaPorData) && db.loadFusoDaOrganizacao
      ? await db.loadFusoDaOrganizacao(enrollment.organization_id)
      : null;

  // A condição «a tarefa deste fluxo foi concluída?» (#5345) pergunta ao BANCO,
  // não ao evento: o status muda por FORA do fluxo (alguém conclui a tarefa na
  // tela) e é justamente durante a espera que isso acontece. Lido só quando o
  // grafo pergunta, como o funil e o fuso.
  const temRegraDeTarefa = graph.nodes.some(
    (n) => n.type === "condition" && n.config.checks.some((c) => c.field === "task_status"),
  );
  const tarefasDoFluxo =
    temRegraDeTarefa && db.loadTarefasDoFluxo
      ? await db.loadTarefasDoFluxo(enrollment.organization_id, enrollment.id)
      : null;

  const lead: LeadFacts = {
    fuso: fusoDaOrg,
    lead_stage: leadRow.lead_stage,
    // #5350 — só a LINHA do negócio, nunca o histórico: motivo é dado do card.
    lost_reason: leadRow.lost_reason ?? null,
    tags: leadRow.tags,
    steps_taken: enrollment.steps_taken,
    // Preenchido LOGO ABAIXO, depois que os eventos forem lidos: o desfecho do
    // passo anterior é dado que mora nos eventos, não na linha do lead.
    last_outcome: null,
    ai_probability: leadRow.ai_probability ?? null,
    ai_probability_band: leadRow.ai_probability_band ?? null,
    contact_name: leadRow.contact_name ?? null,
    custom_fields: leadRow.custom_fields,
    tarefas_do_fluxo: tarefasDoFluxo,
  };

  let waitElapsed: boolean | undefined;
  let wokeEarly: boolean | undefined;
  let continuacaoDaClassificacao: boolean | undefined;
  let actionEnqueued: boolean | undefined;
  let actionRecheckCount: number | undefined;
  let actionCompleted: boolean | undefined;
  let planEnqueued: boolean | undefined;
  let planRecheckCount: number | undefined;
  let repeatTaken: number | undefined;
  let repeatTotal: number | null | undefined;
  let matchReplyOcupado = false;
  let events: EnrollmentEventRef[] = [];

  const smartWaits = node.type === "trigger" ? coletarEsperasAdaptativas(graph.nodes) : [];
  const vaiPlanejar = smartWaits.length > 0 && (enrollment.timing_plan ?? null) === null;
  const precisaEventos =
    vaiPlanejar ||
    node.type === "wait" ||
    node.type === "ai_classify" ||
    node.type === "match_reply" ||
    node.type === "action" ||
    node.type === "repeat" ||
    // O `condition` só entra aqui por causa de `last_outcome`: o desfecho do
    // passo anterior mora nos eventos (evento `ai_classified`), e sem lê-los o
    // motor avaliava a condição contra `null` fixo — controle decorativo.
    node.type === "condition";

  if (precisaEventos) {
    events = await db.loadEnrollmentEvents(enrollment.id);
  }

  if (node.type === "condition") {
    lead.last_outcome = ultimoDesfechoDe(events);
  }

  if (vaiPlanejar) {
    planEnqueued = resolveWaitPhase(events, node.id, enrollment.steps_taken);
    planRecheckCount = events.filter((e) => e.node_id === node.id).length;
  }

  if (node.type === "wait" || node.type === "ai_classify" || node.type === "match_reply" || node.type === "action") {
    waitElapsed = resolveWaitPhase(events, node.id, enrollment.steps_taken);
    // match_reply de captação: a confirmação já enfileirou um evento neste nó.
    // O claim seguinte às vezes chega com steps_taken desalinhado da chave
    // `${node}:${steps-1}` — sem o sufixo de ocupação o motor não lê o SIM.
    // Occupancy NÃO implica timeout: wait_started recém-gravado no mesmo
    // request (ALWAYS → menu → espera de novo) faria no_reply/ALWAYS em
    // cadeia e dispararia o fluxo inteiro de uma vez.
    if (node.type === "match_reply") {
      matchReplyOcupado = occupancyEventCount(events, node.id) > 0;
    }
    if (node.type === "ai_classify" || node.type === "match_reply" || node.type === "wait") {
      const wakeKey = `${node.id}:${enrollment.steps_taken}:wake`;
      wokeEarly = events.some((e) => e.node_id === node.id && e.idempotency_key === wakeKey);
    }
    // #5752 × #5759 — na PRIMEIRA passada do `wait` o wake pode ser a mensagem
    // que a classificação ainda estava aplicando (não corta) ou a resposta ao
    // envio que veio antes da espera (corta). Quem separa é o evento do passo
    // anterior, que já está na trilha. Vale para qualquer wake do `wait` (o
    // tick do cron e o de `aplicarTextoNosFollowups`), inclusive o derivado do
    // texto inline logo abaixo.
    if (node.type === "wait") {
      continuacaoDaClassificacao = inboundEContinuacaoDaClassificacao(events, enrollment.steps_taken);
    }
    if (node.type === "action") {
      // Turno descartado pela suspensão: a estadia RETOMA com um turno novo.
      actionEnqueued = waitElapsed && !turnoDaAcaoDescartado(events, node.id);
      // NÃO é `occupancyEventCount`: o dead-man mede ociosidade DESDE A ÚLTIMA
      // prova de vida do turno, e um adiamento de janela é prova de vida. Ver
      // `rechecksOciososDaAcao` / `EVENTO_ACAO_ADIADA` em node-handlers.ts.
      actionRecheckCount = rechecksOciososDaAcao(events, node.id);
      actionCompleted = actionTurnCompleted(events, node.id);

      // #7201 — O ENVIO ESPERA NA FILA, E O WORKER ESTÁ VIVO. Retido porque o canal
      // não envia, ou liberado com a vez marcada para depois: as duas esperas
      // contavam como turno que nunca fecha e matavam a inscrição.
      //
      // Não é um passo: `steps_taken` não sobe (uma queda de dias esgotaria o
      // `max_steps`) e a chave não é a do passo, então o turno na fila continua
      // sendo o atual para `fn_followup_job_current`. Uma linha por espera no
      // histórico, e não uma por hora: a chave repetida é ignorada.
      if (actionEnqueued && !actionCompleted) {
        const voltaEm = esperaDoEnvioNaFila((await db.turnoDeEnvioPendente?.(enrollment)) ?? null, clock());
        if (voltaEm) {
          await db.insertEnrollmentEvent({
            organization_id: enrollment.organization_id,
            enrollment_id: enrollment.id,
            node_id: node.id,
            event_type: "action_recheck",
            payload: { next_eval_at: voltaEm.toISOString(), envio_em_espera: true },
            idempotency_key: `${node.id}:${enrollment.steps_taken}:em_espera`,
          });
          await db.updateEnrollment(enrollment.id, enrollment.organization_id, {
            next_eval_at: voltaEm.toISOString(),
            claimed_until: null,
          });
          summary.scheduled++;
          return;
        }
      }
    }
  }
  const textoInbound = inboundBodyOverride?.trim() ?? "";
  if (textoInbound && (node.type === "match_reply" || node.type === "wait")) {
    wokeEarly = true;
  }

  if (node.type === "repeat") {
    repeatTaken = repeatTakenFromEvents(events, node.id);
    repeatTotal = repeatTotalFromEvents(events, node.id);
  }

  let lastInboundBody: string | undefined;
  if (textoInbound && node.type === "match_reply") {
    lastInboundBody = textoInbound;
  } else if (
    (node.type === "match_reply" && (wokeEarly || waitElapsed || matchReplyOcupado)) ||
    (node.type === "repeat" && repeatTotal == null)
  ) {
    // Sempre no contato inteiro: a captação e o WhatsApp podem ser conversas
    // diferentes, e filtrar pela conversation_id do enrollment esconde o SIM.
    lastInboundBody =
      (await db.loadLastInboundBody(
        enrollment.organization_id,
        enrollment.contact_id,
        null,
        node.type === "match_reply"
          ? pisoDoInboundDaEspera(node, events, enrollment.updated_at)
          : enrollment.updated_at,
      )) ?? "";
    if (node.type === "match_reply" && lastInboundBody.trim()) {
      wokeEarly = true;
    }
  }

  const nextAlways = selectEdge(graph.edges, node.id, { type: "always" });
  const proximo = nextAlways ? (graph.nodes.find((n) => n.id === nextAlways.target) ?? null) : null;

  let result = processNode({
    node,
    edges: graph.edges,
    enrollment,
    lead,
    clock,
    waitElapsed,
    wokeEarly,
    continuacaoDaClassificacao,
    lastInboundBody,
    actionEnqueued,
    actionRecheckCount,
    actionCompleted,
    smartWaits,
    planEnqueued,
    planRecheckCount,
    repeatTaken,
    repeatTotal,
    proximo,
  });
  // A CONDIÇÃO É REAVALIADA AQUI, no instante do envio — ver
  // `condicao-antes-do-envio.ts`. A decisão tomada no nó de condição pode ter
  // dois dias de idade quando a espera vence, e o lead que saiu da etapa no
  // meio é justamente quem não pode receber a mensagem.
  //
  // Só quando o envio está sendo ENFILEIRADO agora: `recheck` (turno em voo) e
  // `advance` não mandam nada, e reavaliar ali desviaria uma inscrição cujo
  // envio JÁ saiu.
  if (result.kind === "enqueue_turn" && result.purpose === "send_message" && node.type === "action") {
    const desvio = desvioAntesDoEnvio(graph.nodes, graph.edges, node.id, lead, clock());
    if (desvio) {
      await db.insertEnrollmentEvent({
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        event_type: "condition_revalidated",
        payload: { esperado: desvio.esperado, agora: desvio.agora, proximo: desvio.proximo },
        idempotency_key: `${node.id}:${enrollment.steps_taken}:revalidado`,
      });
      logger.info("followup: condição deixou de valer no instante do envio — não enviou", {
        organization_id: enrollment.organization_id,
        enrollment_id: enrollment.id,
        node_id: node.id,
        esperado: desvio.esperado,
        agora: desvio.agora,
      });
      result = { kind: "advance", next_node_id: desvio.proximo, next_eval_at: clock() };
    }
  }

  // #2528 — O TEXTO FIXO VAI COM OS DADOS DE QUEM RECEBE. O render é no
  // ENFILEIRAMENTE (e não no envio) porque são dois caminhos que mandam este
  // `fixed_body`: o worker (`followup-turn.ts`) e o atalho inline
  // (`enviar-texto-fixo.ts`), que não tem segunda passada. Só o nó que manda
  // texto paga a leitura — os demais não renderizam nada.
  const contexto =
    result.kind === "enqueue_turn" && node.type === "action" && node.config.mode === "text"
      ? await db.loadRenderContext?.(enrollment.organization_id, enrollment.contact_id)
      : null;

  await applyResult(
    deps,
    enrollment,
    node,
    result,
    summary,
    smartWaits,
    events,
    node.type === "match_reply" && wokeEarly ? (lastInboundBody ?? "").trim() || null : null,
    contexto,
  );
}

export async function runFollowupTick(deps: TickDeps, opts?: { limit?: number }): Promise<TickSummary> {
  const summary: TickSummary = { claimed: 0, advanced: 0, scheduled: 0, failed: 0, dead: 0 };

  let claimed: EnrollmentRow[];
  try {
    claimed = await deps.db.claimDueEnrollments(opts?.limit ?? DEFAULT_CLAIM_LIMIT, CLAIM_LEASE_SECONDS);
  } catch (err) {
    // Claim falhando é infra (DB fora do ar) — o tick seguinte tenta de novo, e
    // NUNCA lança: derrubar o worker por isso pararia todos os follow-ups.
    //
    // Mas silenciar é o defeito: `claimed: 0` aqui é indistinguível de "nada
    // vencido", que é o estado normal. Se o claim falhar SEMPRE, o follow-up
    // morre inteiro e o sintoma é a ausência de sintoma — ninguém descobre.
    // A doutrina já tem a regra escrita para o audit (`CLAUDE.md`: falha de
    // write gera alerta, não bloqueia); aqui ela vale igual.
    logger.error("followup: claim falhou — tick sem enrollments, NAO e 'nada vencido'", {
      erro: err instanceof Error ? err.message : String(err),
    });
    summary.claim_falhou = true;
    return summary;
  }
  summary.claimed = claimed.length;

  for (const enrollment of claimed) {
    try {
      await processEnrollment(deps, enrollment, summary);
    } catch (err) {
      try {
        // A dormente que acorda com a vaga tomada não FALHOU: ADIA (ver
        // `adiarPelaVagaOcupada`). Só ela — a mesma recusa numa inscrição que já
        // estava viva é corrida de verdade e segue o caminho de falha.
        if (err instanceof VagaDoContatoOcupadaError && enrollment.status === "dormente") {
          await adiarPelaVagaOcupada(deps, enrollment);
          continue;
        }
        // Nunca deixa uma falha de UM enrollment derrubar o tick inteiro.
        await applyHandlerFailure(deps, enrollment, errorMessage(err), summary);
      } catch {
        // Até a escrita de falha falhou (DB fora do ar no meio do tick) — o
        // enrollment fica com o claim até o lease expirar e um tick futuro
        // tenta de novo; nunca deixa isso derrubar os OUTROS enrollments do lote.
      }
    }
  }

  return summary;
}

export interface TarefaDoFluxoLida {
  followup_node_id: string | null;
  status: string;
  created_at: Date | string;
}

/**
 * O status de cada nó `internal_task` desta execução (#5345). Com ciclo no
 * grafo, o MESMO nó pode ter criado mais de uma tarefa: vale a mais RECENTE —
 * é ela que diz se a ligação desta volta aconteceu. A escolha é por
 * `created_at`, não pela ordem em que o banco devolveu as linhas.
 */
export function statusDasTarefasPorNo(linhas: readonly TarefaDoFluxoLida[]): Record<string, string> {
  const maisRecente = new Map<string, { status: string; em: number }>();
  for (const linha of linhas) {
    if (!linha.followup_node_id) continue;
    const em = new Date(linha.created_at).getTime();
    const atual = maisRecente.get(linha.followup_node_id);
    if (!atual || em >= atual.em) maisRecente.set(linha.followup_node_id, { status: linha.status, em });
  }
  return Object.fromEntries([...maisRecente].map(([no, { status }]) => [no, status]));
}

/** Production adapter: `AdminClient` backed by the real Supabase service-role client. */
export function createSupabaseAdminClient(admin: SupabaseClient): AdminClient {
  const revisions=new Map<string,number>();
  return {
    async assertServiceBoundary(enrollment) {
      if (!revisions.has(enrollment.id) && enrollment.revision !== undefined) revisions.set(enrollment.id, enrollment.revision);
      await assertServiceBoundarySupabase(admin, enrollment.service_boundary ?? null);
      // #4191, item 2: o negócio classificado como não comercial não é cobrado.
      // A guarda vive AQUI, ao lado de `assertServiceBoundarySupabase`, porque
      // precisa valer no disparo — o card pode ter sido classificado dias depois
      // da inscrição. Vale no tick do motor; o passo já enfileirado (turn-bridge,
      // enviar-texto-fixo) não passa por aqui.
      // A unidade é o NEGÓCIO da inscrição (`lead_id`), nunca o contato: o outro
      // negócio aberto da mesma pessoa continua sendo cobrado.
      await exigirFollowupComercial(admin, {
        organizationId: enrollment.organization_id,
        enrollmentId: enrollment.id,
        leadId: enrollment.lead_id ?? null,
        boundary: enrollment.service_boundary ?? null,
      });
    },
    async cobrancaEncerrada(enrollment) {
      const c = await lerCobranca(admin, enrollment.organization_id, enrollment.recebimento_id!);
      return (c && EVENTO_DA_SITUACAO[c.status]) ?? null;
    },
    async retornoQueSeguraOFluxo(enrollment) {
      const quando = await quandoDoRetornoVivo(admin, enrollment.organization_id, enrollment.contact_id);
      if (quando === null) return null;
      const { data, error } = await admin
        .from("followup_flow_pointers")
        .select("trigger_config")
        .eq("organization_id", enrollment.organization_id)
        .eq("id", enrollment.pointer_id)
        .maybeSingle();
      if (error) throw new Error(`pointer_query_failed: ${error.message}`);
      const gatilho = triggerConfigSchema.safeParse((data as { trigger_config?: unknown } | null)?.trigger_config);
      if (!gatilho.success || gatilho.data.kind !== "silence") return null;
      return reavaliarDepoisDoRetorno(quando, gatilho.data.params.threshold_minutes);
    },
    async assertAgenda(enrollment){
      // #3813 — A ESCOLHA DO FLUXO VALE TAMBÉM NO TICK. Sem esta leitura o
      // motor usava o padrão (`adiar`) e segurava TODO passo de quem tem
      // horário marcado: um fluxo publicado em `enviar` nunca enviava, e um em
      // `nao_enviar` só voltava a andar depois do compromisso (mandando, no
      // fim, a mensagem que a escolha mandou não mandar). A guarda de moeda
      // continua dentro de `assertAgendaEffectSupabase`.
      const escolha = await escolhaDoFluxo(admin, enrollment.organization_id, enrollment.id);
      await assertAgendaEffectSupabase(admin,{organizationId:enrollment.organization_id,contactId:enrollment.contact_id,enrollmentId:enrollment.id,nodeId:enrollment.current_node_id,escolhaNoEnvio:escolha});
    },
    async turnoDeEnvioPendente(enrollment) {
      const { data: job, error } = await admin
        .from("job_queue")
        .select("run_after, created_at, payload")
        .eq("organization_id", enrollment.organization_id)
        .eq("contact_id", enrollment.contact_id)
        .eq("kind", "followup_turn")
        .eq("status", "pending")
        .eq("payload->>followup_enrollment_id", enrollment.id)
        .eq("payload->>node_id", enrollment.current_node_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!job) return null;
      const payload = (job.payload ?? {}) as Record<string, unknown>;
      // `in`, e não o valor: é a leitura de `jobRetidoSql` (`payload ? marca`).
      if (!(MARCADOR_DE_RETENCAO in payload)) {
        // Os dois saem em ISO UTC, que se compara como texto; ilegível vira `null`.
        const sai = instanteDoBanco(job.run_after);
        const nasceu = instanteDoBanco(job.created_at);
        const marcado = sai !== null && nasceu !== null && sai > nasceu;
        return { retido: false, canal_segura: false, run_after: marcado ? sai : null };
      }
      const canal = payload[MARCADOR_DO_CANAL_RETIDO];
      if (typeof canal !== "string") return { retido: true, canal_segura: false, run_after: null };
      const [sessao, saude] = await Promise.all([
        admin.from("channel_sessions").select("status, archived_at")
          .eq("organization_id", enrollment.organization_id).eq("id", canal).maybeSingle(),
        admin.from("channel_session_health").select("health_hold_active")
          .eq("organization_id", enrollment.organization_id).eq("channel_session_id", canal).maybeSingle(),
      ]);
      if (sessao.error) throw new Error(sessao.error.message);
      if (saude.error) throw new Error(saude.error.message);
      return {
        retido: true,
        // Canal apagado ou arquivado não volta: esperar por ele seria para sempre.
        canal_segura:
          sessao.data !== null &&
          sessao.data.archived_at === null &&
          (sessao.data.status !== SESSION_HEALTHY_STATUS || saude.data?.health_hold_active === true),
        run_after: null,
      };
    },
    async claimDueEnrollments(limit, leaseSeconds) {
      const { data, error } = await admin.rpc("fn_claim_due_followup_enrollments", {
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
      });
      if (error) throw new Error(error.message);
      for(const row of data??[]) revisions.set(row.id,Number(row.revision));
      return (data ?? []) as EnrollmentRow[];
    },
    async loadFlowGraph(orgId, versionId) {
      const { data, error } = await admin
        .from("followup_flow_versions")
        .select("graph")
        .eq("organization_id", orgId)
        .eq("id", versionId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      return flowGraphSchema.parse(data.graph);
    },
    async loadFusoDaOrganizacao(orgId) {
      const { data, error } = await admin
        .from("organizations")
        .select("timezone")
        .eq("id", orgId)
        .maybeSingle();
      // Falha ABERTA: `condicao-por-data` cai no fuso padrão do produto, e o
      // pior que acontece é a comparação de dia usar America/Sao_Paulo. Subir
      // o erro calaria o fluxo inteiro por causa de uma leitura de preferência.
      if (error) {
        logger.warn("followup: fuso da organização não lido; a regra de data usa o padrão", {
          organization_id: orgId,
          error: error.message,
        });
        return null;
      }
      return (data as { timezone?: string | null } | null)?.timezone ?? null;
    },
    async loadFunisDasEtapas(orgId, stageIds) {
      if (stageIds.length === 0) return [];
      const { data, error } = await admin
        .from("crm_stages")
        .select("pipeline_id")
        .eq("organization_id", orgId)
        .in("id", stageIds);
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: { pipeline_id: string | null }) => r.pipeline_id);
    },
    async loadLeadFacts(orgId, contactId, pipelineId) {
      // O recorte por funil entra ANTES do `order`: com dois cards do mesmo
      // contato, quem decide não pode ser quem mudou por último.
      const doContato = admin
        .from("crm_leads")
        // A nota vem embutida no MESMO select: `crm_lead_scores` é 1:1 com o
        // negócio (PK = `lead_id`), e o PostgREST devolve `numeric` como número.
        .select("stage_id, tags, custom_fields, lost_reason, crm_lead_scores(ai_probability, ai_probability_band)")
        .eq("organization_id", orgId)
        .eq("contact_id", contactId);
      const [{ data: lead, error: leadErr }, { data: contact, error: contactErr }] = await Promise.all([
        (pipelineId ? doContato.eq("pipeline_id", pipelineId) : doContato)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        admin.from("contacts").select("name, tags").eq("organization_id", orgId).eq("id", contactId).maybeSingle(),
      ]);
      if (leadErr) throw new Error(leadErr.message);
      if (contactErr) throw new Error(contactErr.message);
      const custom =
        lead?.custom_fields && typeof lead.custom_fields === "object" && !Array.isArray(lead.custom_fields)
          ? (lead.custom_fields as Record<string, unknown>)
          : {};
      return {
        lead_stage: lead?.stage_id ?? null,
        // #5350 — o motivo da perda vem da MESMA linha do negócio que a etapa:
        // duas leituras do card poderiam devolver dois cards diferentes.
        lost_reason: lead?.lost_reason ?? null,
        // #4586 — as duas caixas. A campanha de prospecção grava a etiqueta do
        // nicho no CONTATO; o #4606 passou a copiá-la para o card, mas só no
        // nascimento (card antigo, e etiqueta posta no Inbox/ficha, ficam sem).
        // Ler só `crm_leads.tags` fazia a condição responder «não tem».
        tags: etiquetasDoLead(lead?.tags, contact?.tags),
        contact_name: contact?.name ?? null,
        custom_fields: custom,
        // Um PostgREST antigo devolve o embed 1:1 como lista; o atual, como objeto.
        ...normalizarNota(Array.isArray(lead?.crm_lead_scores) ? lead.crm_lead_scores[0] : lead?.crm_lead_scores),
      };
    },
    /**
     * #2528 — contexto do render das mensagens de follow-up. Linhas INTEIRAS
     * (`*`), porque o renderizador resolve caminho (`{{contact.email}}`,
     * `{{lead.title}}`) — e o MESMO negócio que `loadLeadFacts` escolhe
     * (`updated_at desc`), senão dois caminhos dariam dados diferentes.
     */
    async loadRenderContext(orgId, contactId) {
      const [{ data: lead, error: leadErr }, { data: contact, error: contactErr }] = await Promise.all([
        admin
          .from("crm_leads")
          .select("*")
          .eq("organization_id", orgId)
          .eq("contact_id", contactId)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        admin.from("contacts").select("*").eq("organization_id", orgId).eq("id", contactId).maybeSingle(),
      ]);
      if (leadErr) throw new Error(leadErr.message);
      if (contactErr) throw new Error(contactErr.message);
      const contexto: Record<string, unknown> = {};
      if (contact) contexto.contact = contact;
      if (lead) contexto.lead = lead;
      const pagamento = await pagamentoDoContato(admin, orgId, contactId);
      if (pagamento) contexto.pagamento = pagamento;
      return contexto;
    },
    async loadLastInboundBody(orgId, contactId, conversationId, naoAntesDe) {
      const ids = await idsDoContatoEGemeos(admin, orgId, contactId);
      let q = admin
        .from("messages")
        .select("body")
        .eq("organization_id", orgId)
        .in("contact_id", ids)
        .eq("direction", "inbound")
        // #2815: a reação (👍) é inbound sem `body` — se contasse, esconderia o "SIM" que ela segue.
        .neq("type", "reaction");
      if (conversationId) q = q.eq("conversation_id", conversationId);
      if (naoAntesDe) q = q.gte("sent_at", naoAntesDe);
      const { data, error } = await q.order("sent_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw new Error(error.message);
      return typeof data?.body === "string" ? data.body : null;
    },
    async loadEnrollmentEvents(enrollmentId) {
      const { data, error } = await admin
        .from("followup_enrollment_events")
        .select("node_id, idempotency_key, event_type, payload")
        .eq("enrollment_id", enrollmentId)
        .order("created_at", { ascending: true });
      if (error) throw new Error(error.message);
      return (data ?? []).map((row) => ({
        node_id: row.node_id,
        idempotency_key: row.idempotency_key,
        event_type: row.event_type,
        payload:
          row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
            ? (row.payload as Record<string, unknown>)
            : null,
      }));
    },
    async insertEnrollmentEvent(event) {
      const { error } = await admin.from("followup_enrollment_events").insert(event);
      if (error) {
        if (error.code === "23505") return { inserted: false };
        throw new Error(error.message);
      }
      return { inserted: true };
    },
    async applyEnrollmentStep(id,orgId,patch,event){
      const revision=revisions.get(id);if(revision===undefined) throw new StaleServiceBoundaryError();
      const {data,error}=await admin.rpc("fn_followup_apply_step",{p_org:orgId,p_id:id,p_revision:revision,p_patch:patch,p_event:event});
      if(error?.code==="23505") return;
      if(isFollowupCasRecusado(error)) throw new StaleServiceBoundaryError();
      if(error) throw error;revisions.set(id,Number(data));
    },
    async updateEnrollment(id, orgId, patch) {
      const revision=revisions.get(id);
      if(revision===undefined) throw new StaleServiceBoundaryError();
      const {data,error}=await admin.rpc("fn_followup_patch",{p_org:orgId,p_id:id,p_revision:revision,p_patch:patch});
      if(isFollowupCasRecusado(error)) throw new StaleServiceBoundaryError();
      if(error) throw erroDoPatch(error);
      revisions.set(id,Number(data));
    },
    async loadFlowPointerName(orgId, pointerId) {
      const { data, error } = await admin
        .from("followup_flow_pointers")
        .select("name")
        .eq("organization_id", orgId)
        .eq("id", pointerId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.name ?? null;
    },
    async loadOrgLocale(orgId) {
      const { data } = await admin.from("organizations").select("locale").eq("id", orgId).maybeSingle();
      return (data as { locale?: string | null } | null)?.locale ?? null;
    },
    async insertDeadInboxItem(item) {
      const { error } = await admin.from("agent_inbox_items").insert({
        organization_id: item.organization_id,
        kind: "followup_dead",
        severity: "warn",
        title: item.title,
        body: item.body,
        ref_kind: "followup_enrollment",
        ref_id: item.ref_id,
      });
      if (error) throw new Error(error.message);
    },
    async loadTarefasDoFluxo(orgId, enrollmentId) {
      // SQL pela porta, como `criarTarefaInterna` logo abaixo: as colunas
      // nasceram agora (#5345) e o tipo gerado do Supabase ainda não as conhece.
      const linhas = await portaDaAplicacao().query<TarefaDoFluxoLida>(
        `select followup_node_id, status, created_at
           from crm_tasks
          where organization_id = $1
            and followup_enrollment_id = $2`,
        [orgId, enrollmentId],
      );
      return statusDasTarefasPorNo(linhas);
    },
    async criarTarefaInterna(item) {
      // O negócio NÃO vem na inscrição (migration 0054 guarda o contato), então
      // ele é resolvido aqui do mesmo jeito que `loadLeadFacts` resolve: o
      // negócio mais recente do contato. Sem negócio a tarefa nasce só com o
      // contato — e `dono_do_lead` sem dono é `sem_dono`, recusa registrada,
      // nunca tarefa órfã na lista.
      const { data: lead, error: leadErr } = await admin
        .from("crm_leads")
        .select("id")
        .eq("organization_id", item.organization_id)
        .eq("contact_id", item.contact_id)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (leadErr) throw new Error(leadErr.message);

      const resultado = await criarTarefaNoCrm(portaDaAplicacao(), {
        organizationId: item.organization_id,
        titulo: item.config.titulo,
        venceEmDias: item.config.vence_em_dias,
        atribuirA: item.config.atribuir_a,
        prioridade: item.config.prioridade,
        leadId: (lead as { id: string } | null)?.id ?? null,
        contactId: item.contact_id,
        descricao: null,
        origem: `followup:${item.enrollment_id}`,
        // O vínculo que a condição `task_status` consulta (#5345).
        sourceKind: ORIGEM_FLUXO_DE_FOLLOWUP,
        followupEnrollmentId: item.enrollment_id,
        followupNodeId: item.node_id,
      });
      if (!resultado.ok) {
        logger.warn("followup_internal_task_skipped", {
          organization_id: item.organization_id,
          enrollment_id: item.enrollment_id,
          motivo: resultado.codigo,
        });
      }
    },
    /**
     * #2065 — nó `move_lead`: move o card para outra etapa REUSANDO o escritor
     * de etapa da casa, `moveLeadHandler` — o mesmo que usam o board, o lote,
     * as automações (`create_or_move_lead`) e a tool MCP `crm_move_lead_stage`.
     * Ele é quem valida etapa existente, organização certa, troca de funil
     * (`pipeline_immutable_use_clone`) e reabertura de negócio encerrado; aqui
     * só resolvemos QUAL negócio e repassamos o motivo da perda que o bloco
     * guarda (`lost_reason`, sem padrão escondido) — e deixamos a recusa subir
     * (o `applyResult` registra em `followup_move_lead_failed` sem reverter o avanço).
     *
     * O negócio é o mais recente do contato NO FUNIL DA ETAPA DE DESTINO. O
     * mais recente de qualquer funil, quando o contato tem negócio em dois,
     * escolhia às vezes o do outro funil — e a troca de funil é recusada, então
     * o card nunca andava e o fluxo seguia como se tivesse andado.
     *
     * O ator é o próprio enrollment: a variante não-pessoa do `Actor` é
     * `webhook_source`, e nenhum actor de sistema existe — o id é
     * `followup:<enrollment>`, então a timeline e o audit mostram de onde veio.
     */
    async moverLeadNoFunil(item) {
      const { data: etapa, error: etapaErr } = await admin
        .from("crm_stages")
        .select("pipeline_id")
        .eq("organization_id", item.organization_id)
        .eq("id", item.config.stage_id)
        .maybeSingle();
      if (etapaErr) throw new Error(etapaErr.message);
      if (!etapa) throw new Error("etapa_destino_inexistente");

      const { data: lead, error } = await admin
        .from("crm_leads")
        .select("id")
        .eq("organization_id", item.organization_id)
        .eq("contact_id", item.contact_id)
        .eq("pipeline_id", etapa.pipeline_id)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!lead) {
        // Contato sem negócio neste funil não tem card para mover — não é defeito do fluxo.
        logger.warn("followup_move_lead_skipped", {
          organization_id: item.organization_id,
          enrollment_id: item.enrollment_id,
          motivo: "sem_negocio_no_funil",
        });
        return;
      }
      const handlerCtx: HandlerCtx = {
        organization_id: item.organization_id,
        actor: { type: "webhook_source", id: `followup:${item.enrollment_id}` },
        requestId: `followup:${item.enrollment_id}`,
      };
      // O motivo da perda viaja junto quando quem montou o fluxo escolheu um —
      // sem ele a etapa de perda recusa com 422 e o publish já barrou antes.
      // Sem motivo configurado a chave nem viaja: nada de padrão escondido.
      const motivo = item.config.lost_reason?.trim();
      await moveLeadHandler(
        admin,
        handlerCtx,
        lead.id,
        motivo ? { to_stage_id: item.config.stage_id, lost_reason: motivo } : { to_stage_id: item.config.stage_id },
      );
    },
    /**
     * #2065 — nó `edit_lead_tag`: a MESMA ação `add_tag` do motor de automação,
     * pelo MESMO registro (`getAction`) — merge idempotente, evento
     * `lead.tag_added`/`contact.tag_added` e anti-loop saem de lá, não há nada
     * duplicado aqui.
     *
     * Duas decisões de contexto, e as duas são honestidade de dado:
     *
     * - O lead chega como LINHA INTEIRA (`select *`), não como recorte: a
     *   própria `add_tag` avisa que um recorte faz `prev = []` e o UPDATE
     *   APAGARIA as tags existentes do negócio.
     * - `event` vem VAZIO de propósito. A origem do serviço
     *   (`originFromAutomationEvent`) devolve `null` quando não há evento raiz,
     *   e `null` é a origem "indisponível" — nunca inventamos um id de evento
     *   que não existe no `event_log` para viajar no payload do evento gravado.
     */
    async editarTagDoLead(item) {
      const { data: lead, error } = await admin
        .from("crm_leads")
        .select("*")
        .eq("organization_id", item.organization_id)
        .eq("contact_id", item.contact_id)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);

      const context: Record<string, unknown> = {};
      if (lead) {
        context.lead = lead;
      } else {
        // Sem negócio, a `add_tag` grava no CONTATO — é o alvo dela, não um
        // fallback inventado aqui.
        const { data: contato, error: contatoErr } = await admin
          .from("contacts")
          .select("*")
          .eq("organization_id", item.organization_id)
          .eq("id", item.contact_id)
          .maybeSingle();
        if (contatoErr) throw new Error(contatoErr.message);
        if (contato) context.contact = contato;
      }

      const acao = getAction("add_tag");
      if (!acao) throw new Error("add_tag_nao_registrada");
      const resultado = await acao.execute(
        {
          admin,
          organizationId: item.organization_id,
          // Follow-up não é regra de automação: não inventamos `ruleId` de regra
          // (o anti-laço do motor descarta eventos com `caused_by_rule`).
          ruleId: "",
          ruleName: "Fluxo de follow-up",
          event: {} as EventRow,
          context,
          requestId: `followup:${item.enrollment_id}`,
        },
        { tags: item.config.tags },
      );
      if (resultado.status === "failed") {
        throw new Error(resultado.error ?? "add_tag_failed");
      }
    },
    async abrirAvisoRecuperacaoEsgotada(item) {
      // ── A GUARDA DE ANONIMIZAÇÃO DESTA PORTA (issue #701) ──
      //
      // Esta é a QUARTA porta para `appointment_recovery_review`, e era a única
      // sem guarda: as outras três moram em SQL — `fn_meet_redact_contact`
      // resolve os avisos abertos, `fn_appointment_recover` recusa contato
      // anonimizado, e há um bloco de cura no histórico — e quem escreve este
      // `kind` pelo TypeScript não as encontra.
      //
      // Sem guarda, a régua de um contato anonimizado chega ao fim e abre um
      // aviso apontando para o compromisso que a anonimização tinha desligado:
      // o aviso ressuscitando o vínculo que a LGPD mandou cortar.
      //
      // A checagem vem ANTES do insert porque o PostgREST não expressa
      // `insert ... select` — é por isso que o adaptador pg de `turn-bridge.ts`
      // guarda dentro da escrita, e este não pode. O que sustenta esta versão é
      // a CASCATA: desde esta issue ela cancela `followup_enrollments` do mesmo
      // contato, então uma régua viva aqui é uma régua que existia ANTES da
      // redação (a corrida de um turno já reivindicado é o que a guarda cobre).
      //
      // Ler em duas consultas simples, e não com `contacts!inner(is_anonymized)`
      // num join embutido, pelo mesmo motivo declarado em `lib/lgpd/cascata.ts`:
      // o join embutido depende do nome da FK e nenhum teste local o exercita.
      const { data: compromisso, error: compromissoErr } = await admin
        .from("calendar_appointments")
        .select("contact_id")
        .eq("organization_id", item.organization_id)
        .eq("id", item.appointment_id)
        .maybeSingle();
      if (compromissoErr) throw new Error(compromissoErr.message);

      const contatoId = (compromisso as { contact_id: string | null } | null)?.contact_id ?? null;
      if (contatoId) {
        const { data: contato, error: contatoErr } = await admin
          .from("contacts")
          .select("is_anonymized")
          .eq("organization_id", item.organization_id)
          .eq("id", contatoId)
          .maybeSingle();
        // Leitura que falha não vira aviso: a dúvida não pode ser respondida com
        // uma escrita que ressuscita vínculo cortado.
        if (contatoErr) throw new Error(contatoErr.message);
        if ((contato as { is_anonymized: boolean | null } | null)?.is_anonymized === true) return;
      }

      // A Central mostra o texto como foi gravado: nasce no idioma da organização.
      const idioma = await idiomaDoAviso(admin, item.organization_id);
      const { error } = await admin.from("agent_inbox_items").insert({
        organization_id: item.organization_id,
        // Reusa o kind da 0224 (mesma família: "a recuperação desta falta
        // precisa de olhar humano") — evita migration só para um rótulo, e a
        // Central já sabe renderizar `ref_kind='appointment'`.
        kind: "appointment_recovery_review",
        severity: "warn",
        title: traduzir("Cliente faltou e não respondeu à recuperação", idioma),
        body: traduzir(
          "As mensagens de reengajamento pós-falta foram enviadas e o cliente não respondeu. Decida o próximo passo e mova o card no funil.",
          idioma,
        ),
        ref_kind: "appointment",
        ref_id: item.appointment_id,
        appointment_revision: item.appointment_revision,
      });
      // 23505 = já há aviso para esta (compromisso, revisão): o índice único
      // `inbox_appointment_revision_unique` (0224) garante um por revisão,
      // inclusive depois de resolvido. Repetição é no-op, não erro.
      if (error && error.code !== "23505") throw new Error(error.message);
    },
    async persistirRespostaFollowup(input) {
      await persistirRespostaFollowupSupabase(admin, input);
    },
  };
}
