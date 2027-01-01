/**
 * Zod "shape" schemas for the follow-up flows REST API (Task 3.1).
 * Structural graph validation (min nodes, node/edge shape) lives in
 * `graph-schema.ts`; publish-time semantic checks (reachability, coverage)
 * live in `validate-publish.ts`. This file only covers request bodies.
 */
import { z } from "zod";
import { flowGraphSchema } from "./graph-schema";
import { MAX_THRESHOLD_MINUTES, MIN_THRESHOLD_MINUTES } from "./gap-de-retorno";
import { BASES_DA_PAUSA, MAX_PAUSA_DE_REENTRADA_MINUTES } from "./pausa-de-reentrada";

/**
 * Vocabulário da coluna `surface` (0167; `atendimento` na 0394 — roteiro de
 * perguntas conduzido no turno, módulo opcional `fluxos_atendimento`). A UI não
 * recorta mais por ela; o CHECK do banco espelha esta tupla.
 */
export const FOLLOWUP_FLOW_SURFACES = ["followup", "crm_automation", "atendimento"] as const;
export type FollowupFlowSurface = (typeof FOLLOWUP_FLOW_SURFACES)[number];

/**
 * #6433 — categoria do fluxo, espelhando `followup_flow_pointers.categoria`
 * (migration 9751). `marketing` é o default seguro (fluxo sem marcação): quem
 * pediu «não quer ofertas» não entra nem permanece nele. `servico` é o fluxo
 * de confirmações e lembretes que continua chegando para esse contato.
 */
export const FOLLOWUP_FLOW_CATEGORIAS = ["marketing", "servico"] as const;
export type FollowupFlowCategoria = (typeof FOLLOWUP_FLOW_CATEGORIAS)[number];

export const createFollowupFlowSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  // Superfície do fluxo (default do banco = 'followup'). A tela de Atendimento
  // cria com 'atendimento'; a de Follow-ups, sem o campo.
  surface: z.enum(FOLLOWUP_FLOW_SURFACES).optional(),
  categoria: z.enum(FOLLOWUP_FLOW_CATEGORIAS).optional(),
});

// `cancel_on_reply` (Task 5.2 — reatividade): se true, um enrollment `waiting_reply`
// desse fluxo cancela (outcome='replied') na 1ª resposta do contato em vez de
// acordar o classify. Sibling de `kind` (não dentro de `params`) porque é uma
// política de REAÇÃO À RESPOSTA, ortogonal a como o fluxo foi disparado — vale
// pros kinds igualmente. Default false quando ausente, EXCETO em
// `appointment_no_show`, em que ausente vale true (#3400; ver
// `parseCancelOnReply` em `lib/followup/reactivity.ts`).
const CANCEL_ON_REPLY = { cancel_on_reply: z.boolean().optional() };

/**
 * #3974 — "quando o cliente responder, mover o card para a etapa X", a opção
 * irmã de `cancel_on_reply` no gatilho de ETAPA.
 *
 * Só o `stage_change` a aceita, e não é economia de schema: é o único gatilho
 * que sabe QUAL card armou (o negócio que entrou em `params.stage_id`). Nos
 * outros kinds o fluxo nasce de um contato, de um silêncio ou de um caso, sem
 * card identificado — mover "o negócio do contato" ali seria escolher por ele
 * quando o contato tem dois, e é por isso que a tela também não oferece o campo.
 *
 * As duas opções são ORTOGONAIS: juntas, o card anda e a inscrição é encerrada
 * (a resposta executou o que o fluxo prometia e não há mais o que esperar).
 */
const MOVE_ON_REPLY = { move_to_stage_on_reply: z.string().uuid().optional() };


export const triggerConfigSchema = z.discriminatedUnion("kind", [
  z.strictObject({kind:z.literal("appointment_no_show"),params:z.strictObject({event_type_ids:z.array(z.string().uuid()).optional()}).optional(),...CANCEL_ON_REPLY}),
  z.strictObject({ kind: z.literal("manual"), ...CANCEL_ON_REPLY }),
  z.strictObject({ kind: z.literal("webhook"), ...CANCEL_ON_REPLY }),
  /**
   * #4587 — o filtro do gatilho "negócio criado": em QUAL funil e/ou com QUAL
   * etiqueta o card precisa nascer.
   *
   * Por que ele existe: só há UM fluxo vivo por contato
   * (`idx_followup_enrollments_one_live`). Sem filtro, todo card novo de
   * qualquer funil arma todo fluxo `lead_created` da conta — o card aberto no
   * funil B inscrevia o contato no fluxo do funil A, e essa inscrição, por ser
   * a única permitida, BLOQUEAVA a do funil certo (23505 → skip). O fluxo que
   * devia falar com o cliente ficava calado e o errado falava.
   *
   * Ausentes = comportamento de sempre: qualquer funil, qualquer etiqueta.
   * `tag` é comparada já normalizada (`lib/contacts/tag-normalizada`), porque é
   * essa a forma que o banco guarda.
   */
  z.strictObject({
    kind: z.literal("lead_created"),
    params: z
      .strictObject({
        pipeline_id: z.string().uuid().optional(),
        tag: z.string().trim().min(1).max(40).optional(),
      })
      .optional(),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("stage_change"),
    params: z.strictObject({ stage_id: z.string().uuid() }),
    ...CANCEL_ON_REPLY,
    ...MOVE_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("silence"),
    params: z.strictObject({
      threshold_minutes: z.number().int().min(5).max(10_080),
      segments: z.array(z.string()).optional(),
      // Pausa antes de o fluxo recomeçar para quem já encerrou uma inscrição
      // nele (`lib/followup/pausa-de-reentrada.ts`). Ausente ou 0 = sem pausa.
      reentry_pause_minutes: z.number().int().min(0).max(MAX_PAUSA_DE_REENTRADA_MINUTES).optional(),
      // Teto do silêncio: com ele, o fluxo só começa enquanto o silêncio for
      // RECENTE (entre `threshold_minutes` e este valor). Sem ele, a varredura
      // pega todo contato calado há mais que o mínimo — horas ou dias — e um
      // fluxo de "10 minutos depois" disparava de uma vez para todos ao ser ligado.
      max_silence_minutes: z.number().int().min(5).max(10_080).optional(),
      // De onde a pausa conta (`pausa-de-reentrada.ts`). Ausente = `ultima_mensagem`.
      reentry_pause_basis: z.enum(BASES_DA_PAUSA).optional(),
      // Só alcança quem a EQUIPE já respondeu: na conversa que guarda o inbound
      // mais recente, tem de haver outbound DEPOIS dele. Ausente ou `false` = o
      // comportamento de sempre, byte a byte — ver a seção "Dívida da equipe não
      // é silêncio do cliente" no cabeçalho de `silence-sweep.ts`.
      exige_resposta_da_equipe: z.boolean().optional(),
      /**
       * Quantas vezes NO TOTAL este fluxo pode recomeçar para o mesmo contato.
       * Ausente = sem teto (o comportamento de sempre).
       *
       * A pausa de reentrada só ESPAÇA as repetições; quem nunca responde
       * continua elegível para sempre, porque nada atualiza a última mensagem
       * dele. Sem teto, o fluxo recomeça a cada pausa — 24 h, 48 h, 72 h —
       * indefinidamente.
       */
      max_enrollments_por_contato: z.number().int().min(1).max(50).optional(),
    }),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("inbound_after_silence"),
    params: z.strictObject({
      // Piso 1h / teto 90 dias: `lib/followup/gap-de-retorno.ts`. A tela pede
      // valor + unidade; o fio guarda só minutos.
      threshold_minutes: z.number().int().min(MIN_THRESHOLD_MINUTES).max(MAX_THRESHOLD_MINUTES),
      segments: z.array(z.string()).optional(),
    }),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("case_opened"),
    // ⚠️ `optional`, e não ausente. Um cliente que mande `params: {}` — o
    // formato dos outros kinds — tem de PARSEAR: `strictObject` sem a chave
    // reprovaria esse jsonb, o pointer ficaria `active` sem armar nada, e a
    // falha seria muda. Sem params porque não há o que casar: todo caso aberto
    // da organização dispara todo fluxo armado por caso.
    params: z.strictObject({}).optional(),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    // Cobrança entregue ao cliente (ADR-0009). Sem params: toda cobrança enviada dispara.
    kind: z.literal("payment_link_sent"),
    params: z.strictObject({}).optional(),
    ...CANCEL_ON_REPLY,
  }),
  z.strictObject({
    kind: z.literal("conversation_end"),
    params: z.strictObject({}),
    ...CANCEL_ON_REPLY,
  }),
]);
export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

/**
 * Instalar um modelo pronto (`lib/followup/modelos/`). O corpo é mínimo de
 * propósito: nome, textos, prazos e política de handoff vêm do MODELO, nunca do
 * cliente — quem manda o grafo é o catálogo, e um body que pudesse mandar o seu
 * seria a mesma porta do PATCH com outro nome.
 *
 * `stage_id` só é lido por modelo de gatilho de etapa (`pedeEtapa`), e é
 * conferido contra a organização ativa antes de gravar: etapa de outra org no
 * body é o anti-pattern nº 10 do CLAUDE.md.
 */
export const instalarModeloSchema = z.strictObject({
  model_id: z.string().trim().min(1).max(80),
  stage_id: z.string().uuid().optional(),
  /** Renomear na hora de instalar — duas clínicas na mesma instalação, dois nomes. */
  name: z.string().trim().min(1).max(80).optional(),
});

export const patchFollowupFlowSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  categoria: z.enum(FOLLOWUP_FLOW_CATEGORIAS).optional(),
  draft_graph: flowGraphSchema.optional(),
  handoff_policy: z.enum(["pause", "cancel", "allow"]).optional(),
  /**
   * #3974 — "enviar mesmo com a conversa atribuída a uma pessoa". Por fluxo, e
   * o default é `false` (comportamento de sempre). Lida pelo motor em
   * `lib/followup/envio-com-o-dono.ts`, não pela política de handoff: são duas
   * réguas diferentes, e a de handoff continua valendo para a IA responder.
   */
  send_when_assigned: z.boolean().optional(),
  trigger_config: triggerConfigSchema.optional(),
});

export const rollbackFollowupFlowSchema = z.strictObject({
  version_id: z.string().uuid(),
});

export const createFollowupEnrollmentSchema = z.strictObject({
  pointer_id: z.string().uuid(),
  contact_id: z.string().uuid(),
  // Task 8.6: agente a fixar no enrollment (persona + fila). Opcional — se
  // ausente, resolve-se do próprio pointer (agentes que o armam). Validado
  // contra a org antes de gravar.
  agent_id: z.string().uuid().optional(),
  // #3746: a conversa de onde a inscrição nasceu. Opcional porque a fila de
  // follow-ups inscreve sem ter uma conversa aberta, e porque um cliente antigo
  // que não manda o campo não pode parar de funcionar. Quando vem, é a conversa
  // que a régua de posse confere (o Atendente inscreve o cliente que ele
  // atende); sem ela, vale qualquer conversa do contato atribuída a ele.
  conversation_id: z.string().uuid().optional(),
});
