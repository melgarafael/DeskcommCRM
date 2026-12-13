import type pg from "pg";
import type { JobRow } from "../queue/queue";
import { claimOfJob } from "../queue/claim";
import { reconcileAcceptedSend } from "../edge/crm/send-ledger";
import { createRuntimeSendChannel, type RuntimeSendChannel } from "@/lib/channels/runtime";
import { runBeforeSend } from "../guardrails/before-send";
import { deriveLgpdFromContact, type LgpdContactFields } from "../guardrails/lgpd/legal-basis";
import { assertApprovedReplyPg, assertApprovedReplyReceiptPg } from "@/lib/ai/replies/delivery";
import { registrarEnvioDaRespostaAprovada } from "@/lib/ai/decisao/afirmacao-de-fato";
import { createAdminClient } from "@/lib/supabase/admin";
import { StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { withServiceJob } from "@/lib/atendimento/fronteira-server";
import type { InboundTurnDeps } from "./inbound-turn";
export function createApprovedReplyHandler(
  deps: Pick<InboundTurnDeps, "crmCfg" | "log" | "sleep"> & {
    channel?: (pool: pg.Pool) => RuntimeSendChannel;
  },
) {
  return async (job: JobRow, pool: pg.Pool) => {
    const claim = claimOfJob(job);
    if (!claim || job.kind !== "approved_reply" || !job.contact_id)
      throw new StaleServiceBoundaryError();
    const context = { organizationId: job.organization_id, jobId: job.id, jobClaim: claim };
    /**
     * #2923 — A RESPOSTA APROVADA REGISTRA A OBSERVAÇÃO DA CONFERÊNCIA DE FATO.
     *
     * NÃO confere de novo. O texto já foi revisado por uma pessoa — vetá-lo
     * devolveria ao modelo um texto que não é dele (o mesmo raciocínio que deixa
     * o `send_template` desarmado em `inbound-turn.ts`) —, e a evidência
     * consultada no turno da prévia não existe mais aqui. A conferência já rodou
     * na PRÉVIA: é ela que grava o rótulo do Jev em `jev_observacoes`, com as
     * evidências daquele turno. O que falta — e é o que se faz aqui, só quando a
     * resposta SAI — é o outro lado do par: o `rotulo_atual` de quem chegou ao
     * cliente. É este fechamento que faz a concordância do cartão do Jev contar o
     * modo assistido.
     *
     * Best-effort e idempotente: nunca segura nem derruba o envio (a função não
     * lança; o `try` cobre o client de admin), e um retry do MESMO job não
     * reescreve nada.
     */
    const registrarConferenciaDeFato = async (): Promise<void> => {
      const draftId = typeof job.payload.draft_id === "string" ? job.payload.draft_id : null;
      if (draftId === null) return;
      try {
        await registrarEnvioDaRespostaAprovada(createAdminClient(), {
          organizationId: job.organization_id,
          runId: draftId,
        });
      } catch (err) {
        deps.log.warn("registro da conferência de fato falhou (best-effort)", {
          job_id: job.id,
          error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
        });
      }
    };
    const settle = async (state: string, error?: string) => {
      await pool.query("select fn_reply_settle($1,$2,$3,$4,$5,$6)", [
        job.organization_id,
        job.id,
        claim.worker_id,
        claim.acquired_at,
        state,
        error ?? null,
      ]);
    };
    // O recibo pode ter falhado ANTES do commit. Nesse caso o ledger continua
    // `requested`, mas já carrega o marcador controlado gravado por
    // `send-message` depois que o provedor aceitou. O task NÃO pode voltar a
    // enviar: primeiro tenta reconciliar um recibo que porventura commitou
    // (acima, via `reconcileAcceptedSend`); se não há recibo, para e deixa o
    // resultado como incerto para conferência, nunca como sucesso.
    const reciboIncerto = async (): Promise<boolean> => {
      const { rows } = await pool.query<{ incerto: boolean }>(
        `select exists(
           select 1 from send_ledger
            where organization_id=$1 and job_id=$2 and seq=1
              and status='requested'
              and last_error='approved_reply_receipt_persistence_uncertain'
         ) as incerto`,
        [job.organization_id, job.id],
      );
      return rows[0]?.incerto === true;
    };
    let accepted = false;
    try {
      await assertApprovedReplyReceiptPg(pool, context);
      if (
        await reconcileAcceptedSend(pool, { tenantId: job.organization_id, jobId: job.id, seq: 1 })
      ) {
        accepted = true;
        // #2923: a resposta já chegou ao cliente (aceita antes) — o par da
        // conferência de fato fecha aqui também, sem conferir de novo.
        await registrarConferenciaDeFato();
        await settle("sent");
        return;
      }
      if (await reciboIncerto()) {
        // O provedor aceitou, mas o recibo não tem prova de commit. Não
        // reenvia; deixa explícito que o resultado precisa de conferência.
        await settle("failed", "receipt_uncertain");
        return;
      }
      await withServiceJob(pool, job, async () => {
        const policy = await assertApprovedReplyPg(pool, context);
        const { rows } = await pool.query<
          LgpdContactFields & { daily_message_limit: number | null }
        >(
          `select c.source,c.consent,c.is_anonymized,s.daily_message_limit from contacts c join channel_sessions s on s.organization_id=c.organization_id and s.id=$3 where c.organization_id=$1 and c.id=$2`,
          [job.organization_id, job.contact_id, policy.channel_session_id],
        );
        if (!rows[0]) throw new StaleServiceBoundaryError();
        const channel =
          deps.channel?.(pool) ??
          createRuntimeSendChannel(pool, { ...deps.crmCfg, agentActorId: policy.agent_id });
        const result = await runBeforeSend({
          pool,
          log: deps.log,
          tenantId: job.organization_id,
          leadId: job.contact_id!,
          jobId: job.id,
          agentId: policy.agent_id,
          approvedReply: context,
          channelSessionId: policy.channel_session_id,
          body: policy.body,
          optedOutThisTurn: false,
          crmDailyLimit: rows[0].daily_message_limit,
          now: new Date(),
          // A RESPOSTA aprovada responde a uma mensagem recebida — é um turno de
          // resposta (#1984): a janela que vale é a de `resposta_*`, não a de
          // disparo. Sem isto, a resposta aprovada seria vetada pelo
          // `outside_window` da janela de disparo em vez da de resposta.
          resposta: true,
          lgpd: deriveLgpdFromContact(rows[0], false),
          sleep: deps.sleep,
          send: async (body) => {
            await assertApprovedReplyPg(pool, context);
            return channel.send({
              tenantId: job.organization_id,
              leadId: job.contact_id,
              jobId: job.id,
              jobClaim: claim,
              seq: 1,
              conversationId: policy.conversation_id,
              body,
            });
          },
        });
        if (result.status === "vetoed") {
          await settle(result.nextAllowedAt ? "queued" : "failed", result.code);
          return;
        }
        // The receipt transaction may commit before its HTTP response is lost.
        // Reconcile that acceptance before retrying an unavailable transport.
        if (result.outcome.kind === "unavailable") {
          await assertApprovedReplyReceiptPg(pool, context);
          if (
            await reconcileAcceptedSend(pool, {
              tenantId: job.organization_id,
              jobId: job.id,
              seq: 1,
            })
          ) {
            accepted = true;
            await registrarConferenciaDeFato();
            await settle("sent");
            return;
          }
        }
        switch (result.outcome.kind) {
          case "sent":
          case "already_sent":
            accepted = true;
            await registrarConferenciaDeFato();
            await settle("sent");
            break;
          case "queued":
            await settle("queued", "channel_unavailable");
            break;
          case "blocked":
            await settle("failed", "blocked");
            break;
          default:
            await settle("retry", "send_failed");
        }
      });
    } catch (error) {
      // Persistence trouble after acceptance must leave the same job recoverable.
      // A later acquisition reconciles its ledger; it must not become a new send.
      if (accepted) throw error;
      if (
        await reconcileAcceptedSend(pool, { tenantId: job.organization_id, jobId: job.id, seq: 1 })
      ) {
        await registrarConferenciaDeFato();
        await settle("sent");
        return;
      }
      if (await reciboIncerto()) {
        // Primeira passada com resultado incerto: devolve o job para uma nova
        // aquisição que só confere; a passada seguinte para em
        // `receipt_uncertain` sem enviar de novo.
        await settle("retry", "receipt_uncertain");
        return;
      }
      await settle(
        error instanceof StaleServiceBoundaryError ? "stale" : "failed",
        error instanceof StaleServiceBoundaryError
          ? "context_changed"
          : error instanceof Error && error.message === "reply_body_changed_reapproval_required"
            ? "body_changed"
            : "delivery_failed",
      );
    }
  };
}
