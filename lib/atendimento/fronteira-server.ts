import { assertAgentOperationPg, type AgentOperationContext } from "@/lib/ai/agents/operation";
import { assertApprovedReplyPg } from "@/lib/ai/replies/delivery";
import { assertMeetingDeliveryPg } from "@/lib/agenda/meet-delivery";
import { claimOfJob } from "@/lib/agent-engine/queue/claim";
import { withAgendaEffect, guardAgendaEffect } from "@/lib/agenda/efeito";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Queryable, JobRow } from "@/lib/agent-engine/queue/queue";
import type { ToolSet } from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  assertCurrentServiceBoundary,
  motivoDoCasoForaDaFronteira,
  parseServiceBoundary,
  type CurrentServiceBoundary,
  type ServiceBoundary,
  StaleServiceBoundaryError,
} from "./fronteira";

const execution = new AsyncLocalStorage<{
  db: Queryable;
  boundary: ServiceBoundary | null;
  job?: JobRow;
  agentOperation?: AgentOperationContext;
}>();
export const SERVICE_BOUNDARY_SQL = `select c.organization_id, c.contact_id, c.id as conversation_id,
 c.service_revision::float8 as service_revision, c.current_demanda_id as demanda_id,
 d.revision::float8 as demanda_revision, c.status, d.fechada_em::text as demanda_fechada_em
 from conversations c left join demandas d on d.id=c.current_demanda_id and d.organization_id=c.organization_id and d.contact_id=c.contact_id
 where c.organization_id=$1 and c.id=$2`;
export async function readCurrentServiceBoundary(
  db: Queryable,
  org: string,
  conversation: string,
): Promise<CurrentServiceBoundary | null> {
  const { rows } = await db.query<CurrentServiceBoundary>(SERVICE_BOUNDARY_SQL, [
    org,
    conversation,
  ]);
  return rows[0] ?? null;
}
/**
 * Regra de comparação da fronteira.
 *
 * `caso` (#5336) é a referência ESTÁVEL do retorno humano — caso + conversa +
 * demanda por ID, sem `demandas.revision`: editar próximo passo/prazo da MESMA
 * demanda não pode matar o envio já enfileirado. `snapshot` é a regra dos demais
 * turnos/entregas, onde a revisão faz parte da identidade do trabalho.
 */
export type RegraDaFronteira = "snapshot" | "caso";
export function regraDaFronteiraDoJob(kind: string): RegraDaFronteira {
  return kind === "case_reply_turn" ? "caso" : "snapshot";
}
export async function requireCurrentServiceBoundary(
  db: Queryable,
  boundary: ServiceBoundary | null,
  regra: RegraDaFronteira = "snapshot",
): Promise<void> {
  const current = boundary
    ? await readCurrentServiceBoundary(db, boundary.organization_id, boundary.conversation_id)
    : null;
  if (regra === "caso") {
    if (motivoDoCasoForaDaFronteira(boundary, current) !== null) throw new StaleServiceBoundaryError();
    return;
  }
  assertCurrentServiceBoundary(boundary, current);
}
/**
 * Roda `acao` fora do turno em curso, para um efeito que pertence a OUTRO contato:
 * o agente cancela o compromisso de um cliente e a vaga é oferecida a outro.
 */
export function foraDaFronteira<T>(acao: () => Promise<T>): Promise<T> {
  return execution.exit(acao);
}
export function currentExecutionBoundary(): ServiceBoundary | null {
  return execution.getStore()?.boundary ?? null;
}
export function currentExecutionJob(): JobRow | null {
  return execution.getStore()?.job ?? null;
}
export function currentExecutionAgentOperation(): AgentOperationContext | null {
  return execution.getStore()?.agentOperation ?? null;
}
export function setExecutionAgentOperation(context: AgentOperationContext): void {
  const scope = execution.getStore();
  if (scope) scope.agentOperation = context;
}
/** O lease original não volta a autorizar o turno depois de Assumir → Devolver.
 * A atribuição invalida apenas trabalhos autônomos; aprovação humana, entrega
 * de compromisso e operador têm outra autoridade e não passam por esta regra.
 *
 * #5925 (c) — «DEVOLVER AO AUTOMÁTICO» TAMBÉM TIRA A VEZ DO TURNO ANTIGO.
 *
 * O `Assumir` de uma pessoa já revogava o turno pelo gatilho
 * `trg_interromper_turnos_ao_assumir` (claim/transfer). A devolução ao
 * automático não: ela só limpa o silêncio, grava `assignee_kind='ai'` e a marca
 * `metadata.ia_retomada.em` — sem evento de atribuição e sem mexer em
 * `service_revision`. Com isso o turno que já estava `running` antes da
 * devolução seguia passando por esta guarda e, ao chamar
 * `request_human_handoff`, gravava `force_human = true` e
 * `bot_silenced_until = 'infinity'` por cima da decisão de quem devolveu — a
 * IA era calada de novo depois de a equipe ter mandado ela voltar.
 *
 * A régua é a marca da própria devolução: se `ia_retomada.em` é POSTERIOR ao
 * claim do job, a conversa mudou de mão durante este turno e o turno perdeu a
 * vez. A marca é escrita por TODA devolução ao automático
 * (`camposDaRetomadaDaConversa`, #5568), então o sinal é o mesmo do botão, do
 * token e do cron. Devolução anterior ao claim não conta: o turno nasceu
 * depois dela, já com a conversa de volta para a IA.
 *
 * #6117: a devolução grava esta marca ANTES de soltar `force_human`. Lida junto
 * com a guarda do bloco acima, a ordem diz o seguinte — enquanto a trava está de
 * pé o turno é barrado por ela; no instante em que ela cai, a marca já existe e
 * quem barra é esta régua. Não há janela em que as duas estejam abertas.
 */
export async function requireCurrentAutonomousTurn(
  db: Queryable,
  job: Pick<
    JobRow,
    "id" | "organization_id" | "contact_id" | "kind" | "locked_by" | "claim_acquired_at"
  >,
): Promise<void> {
  if (!["inbound_turn", "followup_turn", "case_reply_turn"].includes(job.kind)) return;
  const claim = claimOfJob(job);
  if (!claim) throw new StaleServiceBoundaryError();
  const { rows } = await db.query<{ current: boolean }>(
    `select exists(select 1 from job_queue j
      where j.organization_id=$1 and j.id=$2
      and j.contact_id=$3 and j.kind=$4 and j.status='running'
      and j.locked_by=$5 and j.locked_at=$6::timestamptz
      and not public.fn_autonomous_turn_revoked($1,j.id)
      -- #5925 (c): a devolução ao automático posterior ao claim tira a vez do
      -- turno. O regex segura o cast de um em que não seja ISO (jsonb é livre;
      -- quem grava a marca usa toISOString, mas a leitura não confia nisso).
      and not exists (
        select 1 from conversations c
        where c.organization_id = j.organization_id
          -- uuid, não ::text: comparar o id como texto descarta o índice e a
          -- guarda (que roda em todo efeito do turno) varria todas as conversas
          -- da organização. A fronteira já foi lida por id uuid no início do job.
          and c.id = (j.payload->'service_boundary'->>'conversation_id')::uuid
          and (c.metadata->'ia_retomada'->>'em') ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}'
          and (c.metadata->'ia_retomada'->>'em')::timestamptz > j.locked_at
      )) as current`,
    [job.organization_id, job.id, job.contact_id, job.kind, claim.worker_id, claim.acquired_at],
  );
  if (!rows[0]?.current) throw new StaleServiceBoundaryError();
}
export async function guardServiceEffect(): Promise<void> {
  const scope = execution.getStore();
  if (scope?.job) await requireCurrentAutonomousTurn(scope.db, scope.job);
  if (scope?.agentOperation) await assertAgentOperationPg(scope.db, scope.agentOperation);
  if (scope)
    await requireCurrentServiceBoundary(
      scope.db,
      scope.boundary,
      regraDaFronteiraDoJob(scope.job?.kind ?? ""),
    );
  if (scope?.job?.kind === "transactional_delivery") {
    const claim = claimOfJob(scope.job);
    if (!claim) assertCurrentServiceBoundary(null, null);
    await assertMeetingDeliveryPg(scope.db, {
      organizationId: scope.job.organization_id,
      jobId: scope.job.id,
      jobClaim: claim!,
    });
  }
  if (scope?.job?.kind === "approved_reply") {
    const claim = claimOfJob(scope.job);
    if (!claim) assertCurrentServiceBoundary(null, null);
    await assertApprovedReplyPg(scope.db, {
      organizationId: scope.job.organization_id,
      jobId: scope.job.id,
      jobClaim: claim!,
    });
  }
  await guardAgendaEffect();
}
/** Continuação sem job (ex.: decisão humana sobre um caso já existente). */
export async function withServiceBoundary<T>(
  db: Queryable,
  boundary: ServiceBoundary | null,
  action: () => Promise<T>,
): Promise<T> {
  await requireCurrentServiceBoundary(db, boundary);
  return execution.run({ db, boundary }, action);
}
/** Trabalho legado é stale. Flywheel/watchdog sem contato não são atendimento. */
export async function withServiceJob<T>(
  db: Queryable,
  job: JobRow,
  action: () => Promise<T>,
): Promise<T> {
  if (
    ![
      "inbound_turn",
      "followup_turn",
      "case_reply_turn",
      "operator_turn",
      "transactional_delivery",
      "approved_reply",
    ].includes(job.kind)
  )
    return action();
  const boundary = parseServiceBoundary(job.payload.service_boundary);
  if (
    boundary &&
    (boundary.organization_id !== job.organization_id || boundary.contact_id !== job.contact_id)
  ) {
    assertCurrentServiceBoundary(null, null);
  }
  await requireCurrentServiceBoundary(db, boundary, regraDaFronteiraDoJob(job.kind));
  await requireCurrentAutonomousTurn(db, job);
  return execution.run({ db, boundary, job }, () =>
    job.kind === "followup_turn" && job.contact_id
      ? withAgendaEffect(
          db,
          {
            organizationId: job.organization_id,
            contactId: job.contact_id,
            jobId: job.id,
            jobClaim: claimOfJob(job),
            enrollmentId:
              typeof job.payload.followup_enrollment_id === "string"
                ? job.payload.followup_enrollment_id
                : undefined,
            nodeId: typeof job.payload.node_id === "string" ? job.payload.node_id : undefined,
          },
          action,
        )
      : action(),
  );
}
/** Guarda no execute real. Tools desconhecidas são mutáveis por default. */
export function guardServiceTools(tools: ToolSet | undefined): ToolSet | undefined {
  if (!tools || !execution.getStore()) return tools;
  const reads = new Set([
    "get_lead_context",
    "get_lead_note",
    "search_knowledge",
    "read_skill_reference",
    // Leitura do banco externo (Fase 5): não toca o CRM, então não há efeito a
    // proteger com a fronteira de atendimento — o SELECT já corre em transação
    // somente-leitura no banco de origem.
    "crm_describe_external_data",
    "crm_query_external_data",
  ]);
  // As guardas das chamadas paralelas de um passo correm em fila: cada `execute`
  // começa na ordem em que o modelo escreveu as chamadas, não na ordem em que a
  // consulta da guarda voltou. É dessa ordem que depende a fila de envio do turno
  // (`lib/agent-engine/agent/fila-de-envio.ts`). Uma guarda que falha não trava as
  // seguintes: cada uma confere o próprio efeito.
  let guardaAnterior: Promise<unknown> = Promise.resolve();
  return Object.fromEntries(
    Object.entries(tools).map(([name, definition]) => {
      if (reads.has(name) || !definition.execute) return [name, definition];
      const execute = definition.execute;
      return [
        name,
        {
          ...definition,
          execute: (...args: Parameters<typeof execute>) => {
            const guarda = guardaAnterior.then(() => guardServiceEffect());
            guardaAnterior = guarda.catch(() => undefined);
            return guarda.then(() => execute(...args));
          },
        },
      ];
    }),
  ) as ToolSet;
}
