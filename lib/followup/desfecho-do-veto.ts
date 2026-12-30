/**
 * #7434 — UMA regra pura para o que um veto de elegibilidade faz com o passo
 * de texto fixo do follow-up, usada nos dois caminhos que disputam o mesmo job:
 *
 *   - cron inline (`lib/followup/enviar-texto-fixo.ts`, transporte `supabase-js`)
 *   - worker (`lib/followup/pessoa-no-comando-no-turno.ts` e
 *     `lib/agent-engine/agent/followup-turn.ts`, transporte `pg`)
 *
 * Antes da #7434 os dois divergiam no mesmo job:
 *   1. Política `allow` com veto de pessoa: o cron (#7428) adiava a inscrição,
 *      enquanto o worker a cancelava em `sendFixedOutbound` — uma política mais
 *      permissiva terminava pior que `pause`.
 *   2. Política `pause` com `ai_opt_out` ou `contato_interno`: o worker adiava
 *      para sempre, enquanto o cron (#7428) encerrava a inscrição com o motivo
 *      do veto.
 */
import type pg from "pg";

import { CHAVE_DA_IA_COM_DONO } from "@/lib/ai/elegibilidade/ia-com-dono";
import { sqlContatoInterno } from "@/lib/contacts/tags-internas";
import { CONVERSATION_TERMINAL_STATUSES } from "@/lib/schemas";

import { ACTION_RECHECK_MAX_MS } from "./node-handlers";

/**
 * Status terminais em SQL (`'closed', 'archived'`), derivados da fonte única
 * `CONVERSATION_TERMINAL_STATUSES` — a mesma derivação de `isLeadInHandoff`.
 * A conversa calada que dispara o veto e a que dá o motivo dele contam pela
 * mesma lista; um literal aqui faria as duas réguas divergirem.
 */
export const STATUS_TERMINAIS_EM_SQL = CONVERSATION_TERMINAL_STATUSES.map((s) => `'${s}'`).join(", ");

export type PoliticaDeHandoff = "allow" | "pause" | "cancel";

export type DesfechoDoVetoDeEnvio =
  | { kind: "skipped"; reason: string }
  | { kind: "deferred"; until: Date; reason: string };

/** Vetos de "há uma pessoa nesta conversa": quem decide o que fazer é a política do fluxo. */
export const VETOS_DE_PESSOA: ReadonlySet<string> = new Set([
  "conversa_silenciada",
  "conversa_de_humano",
  "force_human",
]);

/** Vetos que passam sozinhos: o passo espera em vez de encerrar a inscrição. */
export const VETOS_PASSAGEIROS: ReadonlySet<string> = new Set([
  "canal_desativado",
  "org_nao_operante",
]);

/** Ausente ou desconhecido vale `pause`, o default da coluna `handoff_policy`. */
export function normalizarPoliticaDeHandoff(raw: string | null | undefined): PoliticaDeHandoff {
  return raw === "allow" || raw === "cancel" ? raw : "pause";
}

/**
 * Precedência do motivo de handoff, espelhando `decidirElegibilidade`
 * (`lib/ai/elegibilidade/gate.ts`): `force_human` → `ai_opt_out` →
 * `conversa_silenciada` → `contato_interno`.
 */
export function motivoDoHandoff(flags: {
  forceHuman: boolean;
  aiOptOut: boolean;
  conversaSilenciada: boolean;
  /** Dono humano sem silêncio. A mesma pergunta de `donoHumanoVetaIA`. */
  conversaDeHumano?: boolean;
  contatoInterno: boolean;
}): string | null {
  if (flags.forceHuman) return "force_human";
  if (flags.aiOptOut) return "ai_opt_out";
  if (flags.conversaSilenciada) return "conversa_silenciada";
  if (flags.conversaDeHumano) return "conversa_de_humano";
  if (flags.contatoInterno) return "contato_interno";
  return null;
}

/**
 * Regra pura: decide o desfecho da inscrição dado o motivo do veto e a política
 * de handoff do fluxo.
 *
 * - Vetos passageiros (`canal_desativado`, `org_nao_operante`): adiam até o teto.
 * - Vetos de pessoa (`conversa_silenciada`, `conversa_de_humano`, `force_human`):
 *   - `cancel` → encerra (`skipped`, `pessoa_no_comando`).
 *   - `pause` ou `allow` → adia até o silêncio vencer (limitado ao teto), nunca
 *     cancela (`allow` não pode terminar pior que `pause`).
 * - Demais vetos (`ai_opt_out`, `contato_interno`, `sem_autorizacao`,
 *   `autorizacao_expirada`, etc.): encerram com o próprio motivo, para qualquer política.
 */
export function decidirDesfechoDoVeto(input: {
  motivo: string;
  politica: PoliticaDeHandoff;
  agora: Date;
  /** Timestamp (ms) do fim do silêncio finito da conversa, quando houver. */
  fimDoSilencioMs?: number | null;
}): DesfechoDoVetoDeEnvio {
  const agoraMs = input.agora.getTime();
  const teto = agoraMs + ACTION_RECHECK_MAX_MS;

  if (VETOS_PASSAGEIROS.has(input.motivo)) {
    return { kind: "deferred", until: new Date(teto), reason: input.motivo };
  }

  if (!VETOS_DE_PESSOA.has(input.motivo)) {
    return { kind: "skipped", reason: input.motivo };
  }

  if (input.politica === "cancel") {
    return { kind: "skipped", reason: "pessoa_no_comando" };
  }

  const fim = input.fimDoSilencioMs;
  const ate =
    typeof fim === "number" && Number.isFinite(fim) && fim > agoraMs
      ? Math.min(fim, teto)
      : teto;
  return { kind: "deferred", until: new Date(ate), reason: "pessoa_no_comando" };
}

/**
 * #7495 — Dono humano sem silêncio, só para o envio fixo do follow-up.
 *
 * `isLeadInHandoff` permanece lendo apenas `force_human` + `bot_silenced_until`
 * (contrato espelhado em `lib/inbox/comando-da-conversa.ts` e guardado pelo
 * teste de espelho). No follow-up, porém, o cron veta `conversa_de_humano` via
 * `decidirElegibilidade`; `sendFixedOutbound` consulta esta função para chegar
 * ao mesmo desfecho sem alterar o gate do motor moderno.
 */
export async function conversaDeHumanoNoFollowup(
  pool: pg.Pool,
  tenantId: string,
  leadId: string,
  opcoes: { conversationId?: string | null } = {},
): Promise<boolean> {
  const conversationId = opcoes.conversationId ?? null;
  const escopo = conversationId === null ? "" : "and v.id = $3";
  const { rows } = await pool.query<{ conversa_de_humano: boolean }>(
    `select exists (
       select 1 from conversations v
        where v.organization_id = $1
          and v.contact_id = $2
          and v.status not in (${STATUS_TERMINAIS_EM_SQL})
          and v.assignee_kind = 'user'
          and coalesce((v.metadata->>'${CHAVE_DA_IA_COM_DONO}')::boolean, false) is not true
          ${escopo}
     ) as conversa_de_humano`,
    escopo === "" ? [tenantId, leadId] : [tenantId, leadId, conversationId],
  );
  return rows[0]?.conversa_de_humano === true;
}

/**
 * Leitura via pool `pg` no worker (`sendFixedOutbound`), espelhando `desfechoDoVeto`
 * de `enviar-texto-fixo.ts` sobre a mesma regra pura `decidirDesfechoDoVeto`.
 */
export async function desfechoDoVetoNoWorker(
  pool: pg.Pool,
  alvo: {
    organizationId: string;
    contactId: string;
    enrollmentId: string;
    conversationId?: string | null;
  },
  agora: Date,
): Promise<DesfechoDoVetoDeEnvio> {
  const escopo = alvo.conversationId ? "and v.id = $3" : "";
  const params = alvo.conversationId
    ? [alvo.organizationId, alvo.enrollmentId, alvo.conversationId]
    : [alvo.organizationId, alvo.enrollmentId];

  const { rows } = await pool.query<{
    handoff_policy: string | null;
    force_human: boolean;
    ai_opt_out: boolean;
    contato_interno: boolean;
    conversa_silenciada: boolean;
    conversa_de_humano: boolean;
    fim_do_silencio_ms: number | null;
  }>(
    `select p.handoff_policy,
            c.force_human,
            c.ai_opt_out,
            (${sqlContatoInterno("c")}) as contato_interno,
            exists (
              select 1 from conversations v
               where v.organization_id = e.organization_id
                 and v.contact_id = e.contact_id
                 and v.status not in (${STATUS_TERMINAIS_EM_SQL})
                 and v.bot_silenced_until is not null
                 and v.bot_silenced_until > now()
                 ${escopo}
            ) as conversa_silenciada,
            exists (
              select 1 from conversations v
               where v.organization_id = e.organization_id
                 and v.contact_id = e.contact_id
                 and v.status not in (${STATUS_TERMINAIS_EM_SQL})
                 and v.assignee_kind = 'user'
                 and coalesce((v.metadata->>'${CHAVE_DA_IA_COM_DONO}')::boolean, false) is not true
                 ${escopo}
            ) as conversa_de_humano,
            (select (extract(epoch from max(v.bot_silenced_until)) * 1000)::float8
               from conversations v
              where v.organization_id = e.organization_id
                and v.contact_id = e.contact_id
                and v.status not in (${STATUS_TERMINAIS_EM_SQL})
                and v.bot_silenced_until is not null
                and v.bot_silenced_until <> 'infinity'
                ${escopo}) as fim_do_silencio_ms
       from followup_enrollments e
       join followup_flow_pointers p
         on p.id = e.pointer_id and p.organization_id = e.organization_id
       join contacts c
         on c.id = e.contact_id and c.organization_id = e.organization_id
      where e.organization_id = $1 and e.id = $2`,
    params,
  );
  const linha = rows[0];
  if (!linha) {
    return { kind: "skipped", reason: "O envio foi recusado pelas regras do atendimento." };
  }

  const motivo =
    motivoDoHandoff({
      forceHuman: linha.force_human === true,
      aiOptOut: linha.ai_opt_out === true,
      conversaSilenciada: linha.conversa_silenciada === true,
      conversaDeHumano: linha.conversa_de_humano === true,
      contatoInterno: linha.contato_interno === true,
    }) ?? "conversa_silenciada";

  return decidirDesfechoDoVeto({
    motivo,
    politica: normalizarPoliticaDeHandoff(linha.handoff_policy),
    agora,
    fimDoSilencioMs: linha.fim_do_silencio_ms,
  });
}
