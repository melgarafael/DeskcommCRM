/**
 * GET /api/v1/cron/lgpd-sla-watcher
 *
 * Daily cron (09:00 BRT / 12:00 UTC) — scans active lgpd_requests and fires
 * SLA alarms when requests are approaching / past their threshold:
 *   - data_request  → alarm once D+5 DIAS ÚTEIS have passed since received_at
 *   - redact / store_redact → alarm once D+10 DIAS ÚTEIS have passed
 *
 * ─── A UNIDADE É A MESMA DO `due_at` (#2346) ────────────────────────────────
 *
 * Até 11/12/2026 estes limiares eram contados em DIAS CORRIDOS
 * (`received_at <= agora − 5 dias`), enquanto o prazo que eles antecipam é
 * contado em DIAS ÚTEIS (`computeDueAt`). Os números tinham os mesmos nomes —
 * D+5, D+10 — e réguas diferentes, então o alarme chegava SEMPRE cedo: medido
 * com o calendário brasileiro, 2 dias cedo num data_request recebido em
 * 2026-11-10 e 4 dias cedo num redact recebido em 2026-09-14. O alarme é o que
 * manda o DPO olhar o pedido; acendê-lo antes do marco gasta a atenção de
 * compliance e um e-mail por disparo.
 *
 * A régua agora é `limiarDeDiasUteisAtingido` (`lib/lgpd/sla.ts`), que devolve
 * o MESMO dia que `computeDueAt` gravaria em `due_at` para aquele número de dias
 * úteis — mesma função que escreve a coluna, mesmo calendário do país da
 * organização.
 *
 * Auth: `Authorization: Bearer <INTER...ET>` (fail-closed).
 * Audit: emite `lgpd.sla_watcher_run` quando houve alarme, dedup ou erro — tick
 *   de instalação sem solicitação vencida NÃO audita (ver a guarda "cron que não
 *   fez nada não audita", vigiada por `cron-audita-so-quando-ha-efeito.test.ts`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { limiarDeDiasUteisAtingido } from "@/lib/lgpd/sla";
import { triggerSlaAlarm } from "@/lib/lgpd/sla-alarm";
import { marcaDaSaida, type MarcaDeSaida } from "@/lib/branding/saida";
import { STATUS_ENCERRADOS, type LgpdRequest, type LgpdRequestType } from "@/lib/lgpd/types";
import type { AlarmThreshold } from "@/lib/lgpd/sla-alarm";
import { autorizaCron } from "@/lib/auth/cron-auth";

export const dynamic = "force-dynamic";

/** Max requests processed per cron invocation (safety cap). */
const SCAN_LIMIT = 500;

/**
 * O limiar de cada tipo de pedido, em DIAS ÚTEIS — a unidade do `due_at`.
 *
 * `Record` sobre `LgpdRequestType` de propósito: tipo novo no banco sem limiar
 * aqui vira erro de compilação, e não um alarme mudo.
 */
const LIMIAR_EM_DIAS_UTEIS: Record<LgpdRequestType, number> = {
  data_request: 5,
  redact: 10,
  store_redact: 10,
};

/**
 * O PISO do prefiltro SQL, em DIAS CORRIDOS — deliberadamente MENOR que o
 * limiar, porque dias corridos andam mais rápido que dias úteis.
 *
 * O prefiltro não decide nada; ele só evita trazer a tabela inteira (o teto é
 * `SCAN_LIMIT`). Quem decide é `limiarDeDiasUteisAtingido`, no laço. Se o piso
 * fosse maior que o menor intervalo possível, o prefiltro cortaria pedido que
 * o laço deveria alarmar.
 *
 * O menor intervalo, medido com `computeDueAt` em 2026–2027: 7 dias corridos
 * para 5 úteis e 14 para 10 (o dia do recebimento não conta, e N dias úteis
 * depois dele sempre atravessam um fim de semana). O prefiltro compara
 * INSTANTES e o limiar vence à 0h do dia, então a folga segura é esse mínimo
 * menos 1 (6 e 13). Os pisos 4 e 11 ficam abaixo disso, com margem.
 *
 * Feriado só EMPURRA o limiar para frente, nunca para trás, então estes pisos
 * continuam sendo superset com qualquer calendário.
 */
const PISO_EM_DIAS_CORRIDOS: Record<LgpdRequestType, number> = {
  data_request: 4,
  redact: 11,
  store_redact: 11,
};

interface OrgRow {
  dpo_email: string | null;
  display_name: string | null;
  /** O país decide o texto do alarme (doc 88) — lido nesta mesma consulta. */
  country: string | null;
}

type RequestWithOrg = LgpdRequest & OrgRow;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const startedAt = Date.now();
  // UM relógio para a passada inteira: o prefiltro e o laço têm de ler o mesmo
  // instante, senão a virada do dia civil deixa uma linha fora dos dois.
  const agora = new Date();

  // ────────────────────────────────────────────────────────────────────────
  // Auth — Bearer INTERNAL_CRON_SECRET or INTERNAL_SECRET (fail-closed)
  // ────────────────────────────────────────────────────────────────────────
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  // ────────────────────────────────────────────────────────────────────────
  // Query — system-wide scan via admin client (bypasses RLS intentionally;
  //          this is a platform-level cron, not a tenant-scoped request)
  // O `<=` aqui é o PISO em dias corridos; a decisão é no laço, em dias úteis.
  // ────────────────────────────────────────────────────────────────────────
  const supabaseAdmin = createAdminClient();

  /** O corte do prefiltro para um tipo, no eixo corrido. */
  const corteDoPiso = (tipo: LgpdRequestType): string =>
    new Date(agora.getTime() - PISO_EM_DIAS_CORRIDOS[tipo] * 86_400_000).toISOString();

  const { data: rows, error: queryError } = await supabaseAdmin
    .from("lgpd_requests")
    .select(
      `
      *,
      organizations!inner(
        dpo_email,
        display_name,
        country
      )
    `,
    )
    // Pedido encerrado — inclusive o RECUSADO (#6680) — não tem prazo a cobrar.
    .not("status", "in", `(${STATUS_ENCERRADOS.join(",")})`)
    .or(
      [
        "and(request_type.eq.data_request,received_at.lte." + corteDoPiso("data_request") + ")",
        "and(request_type.in.(redact,store_redact),received_at.lte." + corteDoPiso("redact") + ")",
      ].join(","),
    )
    .limit(SCAN_LIMIT);

  if (queryError) {
    console.error("[lgpd-sla-watcher] query failed", queryError.message);
    return fail("internal_error", "Failed to query lgpd_requests.", 500, { requestId });
  }

  const requests = (rows ?? []) as unknown as RequestWithOrg[];

  // ────────────────────────────────────────────────────────────────────────
  // Process each request
  // ────────────────────────────────────────────────────────────────────────
  let alarmedCount = 0;
  let dedupedCount = 0;
  let errorsCount = 0;
  /** Linhas que o piso trouxe e o limiar em DIAS ÚTEIS ainda não alcançou. */
  let belowThreshold = 0;

  // Uma organização pode ter muitas solicitações vencidas no mesmo lote (o teto
  // é 500), e a marca dela é a mesma para todas. Sem esta memória o cron faria
  // uma leitura de `organizations.settings` por LINHA para devolver o mesmo
  // objeto. Vive só dentro desta invocação de propósito: o próximo ciclo (12h
  // depois) tem de reler, senão uma troca de marca demoraria meio dia a valer.
  const marcaPorOrg = new Map<string, MarcaDeSaida>();
  const marcaDe = async (orgId: string): Promise<MarcaDeSaida> => {
    const guardada = marcaPorOrg.get(orgId);
    if (guardada) return guardada;
    const resolvida = await marcaDaSaida(orgId, { semMemo: true });
    marcaPorOrg.set(orgId, resolvida);
    return resolvida;
  };

  // O calendário é por PAÍS, e o país vem na mesma consulta que já trouxe o
  // encarregado. Memória por invocação: `perfilDoPais` é puro, mas o `Set` de
  // feriados tem 12 × 101 datas — montá-lo por LINHA seria trabalho por nada.
  const feriadosPorPais = new Map<string, Set<string>>();
  const feriadosDoPais = (country: string | null): Set<string> => {
    const chave = (country ?? "").trim().toUpperCase();
    const guardado = feriadosPorPais.get(chave);
    if (guardado) return guardado;
    const feriados = new Set(perfilDoPais(country).calendario.feriados);
    feriadosPorPais.set(chave, feriados);
    return feriados;
  };

  for (const row of requests) {
    // Extract org columns from the joined relation
    const orgData = (row as unknown as { organizations: OrgRow }).organizations;

    // ──────────────────────────────────────────────────────────────────────
    // O LIMIAR, na unidade do `due_at` (#2346).
    //
    // O `<=` do prefiltro é um PISO em dias corridos: ele traz linhas de mais,
    // nunca de menos. Quem decide se o marco chegou é esta linha, e ela conta
    // dias ÚTEIS com o calendário do país da organização — a mesma função
    // (`computeDueAt`, via `limiarDeDiasUteisAtingido`) que grava `due_at`.
    //
    // Sem esta guarda, o alarme chegava sempre cedo: 5 dias corridos caem antes
    // do 5.º dia útil, e o e-mail ao DPO anunciava um prazo que ainda não tinha
    // chegado.
    // ──────────────────────────────────────────────────────────────────────
    const diasDoLimiar = LIMIAR_EM_DIAS_UTEIS[row.request_type] ?? LIMIAR_EM_DIAS_UTEIS.redact;
    if (
      !limiarDeDiasUteisAtingido(
        row.received_at,
        diasDoLimiar,
        agora,
        feriadosDoPais(orgData?.country ?? null),
      )
    ) {
      belowThreshold++;
      continue;
    }

    const threshold: AlarmThreshold =
      row.request_type === "data_request" ? "data_request_d5" : "redact_d10";

    const dpoEmail = orgData?.dpo_email ?? null;
    const orgName = orgData?.display_name ?? null;

    // Build a clean LgpdRequest (strip joined columns)
    const lgpdRequest: LgpdRequest = {
      id: row.id,
      organization_id: row.organization_id,
      request_type: row.request_type,
      source: row.source,
      contact_id: row.contact_id,
      external_customer_id: row.external_customer_id,
      status: row.status,
      attempts: row.attempts,
      received_at: row.received_at,
      due_at: row.due_at,
      completed_at: row.completed_at,
      request_payload: row.request_payload,
      result: row.result,
      error_message: row.error_message,
      cascaded_to: row.cascaded_to,
      emergency: row.emergency,
      scope: row.scope,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };

    try {
      const result = await triggerSlaAlarm({
        request: lgpdRequest,
        threshold,
        organizationDpoEmail: dpoEmail,
        organizationName: orgName,
        marca: await marcaDe(row.organization_id),
        country: orgData?.country ?? null,
      });

      if (result.reason === "dedup_24h") {
        dedupedCount++;
      } else if (result.alarmed) {
        alarmedCount++;
      } else {
        // alarmed=false but no dedup reason — both sentry + email failed
        errorsCount++;
      }
    } catch (err) {
      errorsCount++;
      console.error("[lgpd-sla-watcher] triggerSlaAlarm threw for request", row.id, err);
    }
  }

  const durationMs = Date.now() - startedAt;
  const scanned = requests.length;

  // ────────────────────────────────────────────────────────────────────────
  // Master audit entry (fire-and-forget)
  // ────────────────────────────────────────────────────────────────────────
  // Varredura que não achou solicitação vencida não é mutação e não ocupa linha
  // de auditoria (mesmo critério do snooze-watcher e do recover-stuck-messages).
  //
  // `deduped` ENTRA na condição, e aqui a régua é mais generosa que nos irmãos
  // de propósito: dedup significa que existe prazo LGPD estourado sendo
  // reencontrado, e num caminho de compliance o registro de que o alarme
  // continua de pé vale mais que a linha economizada. O que sai é só o tick de
  // uma instalação sem nenhuma solicitação vencida — que é o caso normal.
  if (alarmedCount > 0 || dedupedCount > 0 || errorsCount > 0) {
    void audit({
      action: "lgpd.sla_watcher_run",
      requestId,
      bypassedRls: true,
      metadata: {
        scanned,
        below_threshold: belowThreshold,
        alarmed: alarmedCount,
        deduped: dedupedCount,
        errors: errorsCount,
        duration_ms: durationMs,
      },
    });
  }

  return ok(
    {
      scanned,
      below_threshold: belowThreshold,
      alarmed: alarmedCount,
      deduped: dedupedCount,
      errors: errorsCount,
    },
    { requestId },
  );
}
