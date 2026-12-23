/**
 * GET /api/v1/lgpd/requests
 *
 * Lista paginada de lgpd_requests para o tenant ativo.
 * Apenas role >= admin pode acessar (lgpd:execute permission).
 * organization_id sempre resolvido de sessão confiável — nunca do body.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { computeSlaBucket, faixaDeDueAtDoBalde } from "@/lib/lgpd/balde-de-sla";
import { statusEncerradosIn } from "@/lib/lgpd/status-encerrados";

export const dynamic = "force-dynamic";

const COLUNAS_DA_LISTA =
  "id, organization_id, request_type, source, contact_id, external_customer_id, status, attempts, received_at, due_at, completed_at, emergency, scope, error_message";

/**
 * Tamanho de cada fatia ao varrer candidatos de `warning`/`ok` antes de paginar.
 * Mantém a leitura abaixo do limite padrão de 1.000 linhas por resposta do PostgREST.
 */
const LOTE_DE_VARREDURA_SLA = 1000;

const querySchema = z.object({
  status: z
    .enum(["received", "processing", "completed", "failed", "pending_review", "refused"])
    .optional(),
  type: z
    .enum(["redact", "data_request", "store_redact"])
    .optional(),
  sla_bucket: z.enum(["overdue", "critical", "warning", "ok"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/**
 * O BALDE DE SLA da linha é `computeSlaBucket`, de `lib/lgpd/balde-de-sla.ts` —
 * função pura, testada em `tests/unit/lgpd-prazo-e-dia-civil.test.ts`. O motivo
 * de a régua não estar neste arquivo está no cabeçalho de lá.
 */

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const authz = await requireRole("admin", {
    requestId,
    resource: "lgpd_requests",
    allowPlatformAdmin: "leitura",
    permiteOrgSuspensa: true,
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org: activeOrg } = authz;

  const supabase = await createClient();

  // Parse + validate query params
  const rawParams: Record<string, string> = {};
  req.nextUrl.searchParams.forEach((v, k) => {
    rawParams[k] = v;
  });
  const parsed = querySchema.safeParse(rawParams);
  if (!parsed.success) {
    return fail("validation_failed", t("Parâmetros inválidos."), 422, {
      details: parsed.error.flatten(),
      requestId,
    });
  }
  const { status, type, sla_bucket: slaBucket, page, limit } = parsed.data;

  const orgId = activeOrg.orgId;
  const offset = (page - 1) * limit;
  const agora = new Date();
  const faixaSla = slaBucket ? faixaDeDueAtDoBalde(slaBucket, agora) : null;

  // `warning` e `ok` dependem da fração da janela entre `received_at` e `due_at`.
  // O SQL elimina `overdue`/`critical` (e `due_at IS NULL` em `warning`) e
  // classificamos o conjunto reduzido ANTES de contar e cortar a página (#6581).
  if (slaBucket && faixaSla?.modo === "candidatos") {
    const correspondentes = [];
    for (let cursor = 0; ; cursor += LOTE_DE_VARREDURA_SLA) {
      let batchQuery = supabase
        .from("lgpd_requests")
        .select(COLUNAS_DA_LISTA)
        .eq("organization_id", orgId);

      if (status) batchQuery = batchQuery.eq("status", status);
      if (type) batchQuery = batchQuery.eq("request_type", type);
      // Pedido encerrado não entra em filtro de balde (#6753).
      batchQuery = batchQuery.not("status", "in", statusEncerradosIn());
      if (faixaSla.incluiSemPrazo) {
        batchQuery = batchQuery.or(`due_at.is.null,due_at.gte.${faixaSla.aPartirDe}`);
      } else {
        batchQuery = batchQuery.gte("due_at", faixaSla.aPartirDe);
      }

      const { data: lote, error: dbErr } = await batchQuery
        .order("due_at", { ascending: true, nullsFirst: false })
        .order("received_at", { ascending: false })
        .order("id", { ascending: true })
        .range(cursor, cursor + LOTE_DE_VARREDURA_SLA - 1);

      if (dbErr) {
        return fail("internal_error", dbErr.message, 500, { requestId });
      }

      const linhas = lote ?? [];
      for (const r of linhas) {
        const bucket = computeSlaBucket(r.due_at, r.received_at, agora, r.status);
        if (bucket === slaBucket) {
          correspondentes.push({ ...r, sla_bucket: bucket });
        }
      }

      if (linhas.length < LOTE_DE_VARREDURA_SLA) break;
    }

    const total = correspondentes.length;
    const pagina = correspondentes.slice(offset, offset + limit);

    return ok(pagina, {
      requestId,
      meta: {
        total,
        page,
        limit,
        has_more: offset + limit < total,
      },
    });
  }

  // Sem filtro de SLA ou com balde exato no SQL (`overdue`/`critical`):
  // contagem e paginação aplicam o mesmo recorte de `due_at` antes do `.range()`.
  let countQuery = supabase
    .from("lgpd_requests")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId);
  if (status) countQuery = countQuery.eq("status", status);
  if (type) countQuery = countQuery.eq("request_type", type);
  if (slaBucket) countQuery = countQuery.not("status", "in", statusEncerradosIn());
  if (faixaSla?.modo === "exato") {
    if (faixaSla.aPartirDe) countQuery = countQuery.gte("due_at", faixaSla.aPartirDe);
    countQuery = countQuery.lt("due_at", faixaSla.antesDe);
  }
  const { count, error: countErr } = await countQuery;
  if (countErr) {
    return fail("internal_error", countErr.message, 500, { requestId });
  }
  const total = count ?? 0;

  // Data query
  let dataQuery = supabase
    .from("lgpd_requests")
    .select(COLUNAS_DA_LISTA)
    .eq("organization_id", orgId);

  if (status) dataQuery = dataQuery.eq("status", status);
  if (type) dataQuery = dataQuery.eq("request_type", type);
  if (slaBucket) dataQuery = dataQuery.not("status", "in", statusEncerradosIn());
  if (faixaSla?.modo === "exato") {
    if (faixaSla.aPartirDe) dataQuery = dataQuery.gte("due_at", faixaSla.aPartirDe);
    dataQuery = dataQuery.lt("due_at", faixaSla.antesDe);
  }

  const { data: rows, error: dbErr } = await dataQuery
    .order("due_at", { ascending: true, nullsFirst: false })
    .order("received_at", { ascending: false })
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1);
  if (dbErr) {
    return fail("internal_error", dbErr.message, 500, { requestId });
  }

  // Balde por linha. A régua mora em `lib/lgpd/balde-de-sla.ts` porque é
  // aritmética de DIA CIVIL (`due_at` guarda um dia, não um instante) e
  // aritmética testada precisa ficar onde o teste alcança. A versão que estava
  // neste arquivo comparava milissegundos e marcava "Vencido" 26h antes do prazo.
  const enriched = (rows ?? []).map((r) => ({
    ...r,
    sla_bucket: computeSlaBucket(r.due_at, r.received_at, agora, r.status),
  }));

  return ok(enriched, {
    requestId,
    meta: {
      total,
      page,
      limit,
      has_more: offset + limit < total,
    },
  });
}
