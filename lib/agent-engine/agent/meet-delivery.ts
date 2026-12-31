import type pg from "pg";
import { reconcileAcceptedSend } from "../edge/crm/send-ledger";
import type { JobRow } from "../queue/queue";
import { claimOfJob } from "../queue/claim";
import type { CrmEdgeConfig } from "../edge/crm/mcp-client";
import { createRuntimeSendChannel, type RuntimeSendChannel } from "@/lib/channels/runtime";
import type { Logger } from "../obs/logger";
import { runBeforeSend } from "../guardrails/before-send";
import { deriveLgpdFromContact, type LgpdContactFields } from "../guardrails/lgpd/legal-basis";
import { withServiceJob } from "@/lib/atendimento/fronteira-server";
import { parseServiceBoundary, StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import {
  assertMeetingDeliveryPg,
  assertMeetingDeliveryReceiptPg,
  MeetingDeliveryBlockedError,
} from "@/lib/agenda/meet-delivery";
import { meetVideoUrl } from "@/lib/agenda/google/meet";
import { textoDoCompromisso, type MotivoDaEntrega } from "@/lib/agenda/texto-do-compromisso";
import { normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";

export function createMeetDeliveryHandler(deps: {
  crmCfg: CrmEdgeConfig;
  log: Logger;
  channel?: (pool: pg.Pool) => RuntimeSendChannel;
  sleep?: (ms: number) => Promise<void>;
}) {
  return async (job: JobRow, pool: pg.Pool) => {
    const claim = claimOfJob(job);
    if (!claim || !job.contact_id || job.kind !== "transactional_delivery")
      throw new StaleServiceBoundaryError();
    const context = { organizationId: job.organization_id, jobId: job.id, jobClaim: claim };
    const settle = async (state: string, retryAt?: Date) => {
      await pool.query("select fn_meet_delivery_settle($1,$2,$3,$4,$5,$6)", [
        job.organization_id,
        job.id,
        claim.worker_id,
        claim.acquired_at,
        state,
        retryAt?.toISOString() ?? null,
      ]);
    };
    try {
      await withServiceJob(pool, job, async () => {
        await assertMeetingDeliveryReceiptPg(pool, context);
        if (
          await reconcileAcceptedSend(pool, {
            tenantId: job.organization_id,
            jobId: job.id,
            seq: 1,
          })
        ) {
          await settle("sent");
          return;
        }
        await assertMeetingDeliveryPg(pool, context);
        const boundary = parseServiceBoundary(job.payload.service_boundary)!;
        const { rows } = await pool.query<
          LgpdContactFields & {
            meeting_url: string;
            location_kind: string;
            starts_at: string;
            time_zone: string;
            channel_session_id: string;
            daily_message_limit: number | null;
            archived_at: string | null;
            contact_locale: string | null;
            organization_locale: string;
            meeting_delivery_body: string | null;
            meeting_rescheduled_body: string | null;
          }
        >(
          // O texto do tipo entra pela ESQUERDA: compromisso sem tipo (ou com
          // tipo apagado) continua entregando a frase de fábrica. `event_type_id`
          // é `on delete set null`, então o LEFT JOIN é o normal, não exceção.
          `select a.meeting_url,a.location_kind,a.starts_at,a.time_zone,c.source,c.consent,c.is_anonymized,c.locale as contact_locale,o.locale as organization_locale,v.channel_session_id,s.daily_message_limit,to_jsonb(s)->>'archived_at' as archived_at,t.meeting_delivery_body,t.meeting_rescheduled_body
           from calendar_appointments a join contacts c on c.organization_id=a.organization_id and c.id=a.contact_id
           join organizations o on o.id=a.organization_id
           join conversations v on v.organization_id=a.organization_id and v.contact_id=c.id and v.id=$3
           join channel_sessions s on s.organization_id=v.organization_id and s.id=v.channel_session_id
           left join calendar_event_types t on t.organization_id=a.organization_id and t.id=a.event_type_id
           where a.organization_id=$1 and a.id=$2 and a.contact_id=$4`,
          [
            job.organization_id,
            job.payload.appointment_id,
            boundary.conversation_id,
            job.contact_id,
          ],
        );
        const row = rows[0];
        const url = meetVideoUrl(row?.meeting_url);
        // ⛔ A EXIGÊNCIA DE LINK VALE SÓ ONDE O LOCAL É O MEET, e a assimetria é
        // deliberada: visita e ligação não têm sala, e recusar a entrega delas
        // por falta de link era o que mantinha compromisso presencial fora do
        // CRM. Onde o local É o Meet, o link continua obrigatório — mandar uma
        // reunião sem como entrar nela é pior que não mandar.
        const ehMeet = row?.location_kind === "google_meet";
        if (!row || row.archived_at || (ehMeet && !url)) {
          await settle("blocked:channel");
          return;
        }
        const channel =
          deps.channel?.(pool) ??
          createRuntimeSendChannel(pool, {
            ...deps.crmCfg,
            agentActorId: "agent-engine:meet-delivery",
          });
        // O motivo decide QUAL texto do tipo vale: repetir a frase de primeiro
        // envio numa remarcação faria o cliente achar que o sistema errou.
        // Sem motivo no payload, `primeiro_envio` — o certo para toda entrega
        // que já estava na fila antes deste campo existir.
        const motivo = (job.payload.motivo as MotivoDaEntrega | undefined) ?? "primeiro_envio";
        const result = await runBeforeSend({
          pool,
          log: deps.log,
          tenantId: job.organization_id,
          leadId: job.contact_id!,
          jobId: job.id,
          meetingDelivery: context,
          channelSessionId: row.channel_session_id,
          crmDailyLimit: row.daily_message_limit,
          body: textoDoEnvioDoMeet({
            // O motivo viaja no payload do job, posto por quem enfileirou.
            motivo,
            startsAt: row.starts_at,
            timeZone: row.time_zone,
            // Sem Meet não há link, e o texto não inventa um.
            url: ehMeet ? url : null,
            idioma: normalizarIdioma(row.contact_locale ?? row.organization_locale),
            // Os dois textos do TIPO; qual vale é a regra de `textoDoEnvioDoMeet`.
            entregaDoTipo: row.meeting_delivery_body,
            remarcacaoDoTipo: row.meeting_rescheduled_body,
          }),
          optedOutThisTurn: false,
          now: new Date(),
          lgpd: deriveLgpdFromContact(row, false),
          ...(deps.sleep ? { sleep: deps.sleep } : {}),
          send: async (body) => {
            await assertMeetingDeliveryPg(pool, context);
            return channel.send({
              tenantId: job.organization_id,
              leadId: job.contact_id,
              jobId: job.id,
              jobClaim: claim,
              seq: 1,
              conversationId: boundary.conversation_id,
              body,
            });
          },
        });
        if (result.status === "vetoed") {
          const reason = motivoDoBloqueioDaEntrega(result.code);
          await settle(result.nextAllowedAt ? "queued" : `blocked:${reason}`, result.nextAllowedAt);
          return;
        }
        switch (result.outcome.kind) {
          case "sent":
          case "already_sent":
            await settle("sent");
            break;
          case "queued":
            await settle("queued");
            break;
          case "blocked":
            await assertMeetingDeliveryPg(pool, context);
            await settle("blocked:opt_out");
            break;
          default:
            await assertMeetingDeliveryPg(pool, context);
            await settle("retry");
        }
      });
    } catch (error) {
      await settle(
        error instanceof MeetingDeliveryBlockedError
          ? `blocked:${error.reason}`
          : error instanceof StaleServiceBoundaryError
            ? "stale"
            : "retry",
      );
    }
  };
}

/**
 * O código do veto do `runBeforeSend` no vocabulário de `fn_meet_delivery_settle`
 * (`blocked:<motivo>`). A lista do banco é FECHADA: motivo fora dela lança
 * `meet_reason_invalid`, o settle cai no `retry` e a entrega termina `failed`.
 */
export function motivoDoBloqueioDaEntrega(code: string): string {
  if (code === "contato_bloqueado") return "opt_out";
  // #3310: a pausa por handoff não é opt-out. "opt_out" mandava quem opera a
  // entrega procurar um descadastro que não existe; `force_human` é o nome
  // exato, e já está na lista do banco.
  if (code === "atendimento_com_humano") return "force_human";
  if (code.startsWith("lgpd_")) return "lgpd";
  if (code === "messaging_window_closed") return "limits";
  return "guardrail";
}

/**
 * O texto que o WORKER manda, a partir dos dois textos do tipo.
 *
 * Existe separada do handler porque é a única decisão de texto do envio: com o
 * motivo `remarcado` vale `meeting_rescheduled_body`; nos demais,
 * `meeting_delivery_body`. Vazio/NULL em qualquer um cai na frase de fábrica
 * dentro de `textoDoCompromisso` — a mesma régua de sempre, nunca uma segunda.
 *
 * Pura e exportada para o teste medir a ESCOLHA sem banco; o handler não tem
 * outro lugar onde montar a frase.
 */
export function textoDoEnvioDoMeet(input: {
  motivo: MotivoDaEntrega;
  startsAt: string;
  timeZone: string;
  url: string | null;
  idioma: Idioma;
  entregaDoTipo: string | null;
  remarcacaoDoTipo: string | null;
}): string {
  return textoDoCompromisso({
    motivo: input.motivo,
    startsAt: input.startsAt,
    timeZone: input.timeZone,
    url: input.url,
    idioma: input.idioma,
    molde: input.motivo === "remarcado" ? input.remarcacaoDoTipo : input.entregaDoTipo,
  });
}

/**
 * ⚠️ MANTIDA, e agora DELEGANDO.
 *
 * Ela é exportada e há teste em cima dela. Reescrever o corpo aqui criaria DUAS
 * réguas para o mesmo texto, e duas réguas divergem na primeira mudança.
 * `url` obrigatório aqui, porque todo chamador atual tem link — quem não tem
 * chama `textoDoCompromisso` direto.
 */
export function meetingDeliveryBody(
  startsAt: string,
  timeZone: string,
  url: string,
  idioma: Idioma,
): string {
  return textoDoCompromisso({ startsAt, timeZone, url, idioma });
}
