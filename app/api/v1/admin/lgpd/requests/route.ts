/**
 * GET /api/v1/admin/lgpd/requests
 *
 * Cross-tenant list of lgpd_requests — platform admin only.
 * Service-role client (bypasses RLS). organization_id NEVER from body.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { computeRiskLevel, faixaDeDueAtDoNivelDeRisco } from "@/lib/lgpd/balde-de-sla";
import { statusEncerradosIn } from "@/lib/lgpd/status-encerrados";
import { STATUS_ENCERRADOS } from "@/lib/lgpd/types";

/**
 * Tamanho de cada lote da varredura quando o filtro de risco depende da régua
 * em memória (`warning`/`ok`) ou de uma borda de horário (`at_risk`). Fica
 * abaixo do teto padrão de 1.000 linhas por resposta do PostgREST.
 */
const LOTE_DE_VARREDURA_DO_RISCO = 1000;

export const dynamic = "force-dynamic";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const querySchema = z.object({
  status: z
    .enum(["received", "processing", "completed", "failed", "pending_review", "refused"])
    .optional(),
  request_type: z
    .enum(["redact", "data_request", "store_redact"])
    .optional(),
  risk_level: z.enum(["expired", "at_risk", "warning", "ok"]).optional(),
  tenant_id: z.string().uuid().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// ---------------------------------------------------------------------------
// Risk level
//
// `computeRiskLevel` mora em `lib/lgpd/balde-de-sla.ts`, ao lado do balde da
// organização: os dois selos classificam o mesmo `due_at` e têm de virar no mesmo
// instante. A versão que estava aqui comparava milissegundos e marcava `expired`
// às 21h da VÉSPERA do prazo — a causa e a medição estão no cabeçalho de lá.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

interface CursorPayload {
  due_at: string | null;
  received_at: string;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function decodeCursor(cursor: string): CursorPayload | null {
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf-8")) as CursorPayload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// GET handler
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  let adminCtx: Awaited<ReturnType<typeof requirePlatformAdmin>>;
  try {
    adminCtx = await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId, "Platform admin required.");
  }

  const parsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_error", "Parâmetros inválidos.", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const { status, request_type, risk_level, tenant_id, cursor, limit } = parsed.data;
  const admin = createAdminClient();
  const cursorPayload = cursor ? decodeCursor(cursor) : null;
  const agora = new Date();
  const encerrados = new Set<string>(STATUS_ENCERRADOS);
  const faixaRisco = risk_level ? faixaDeDueAtDoNivelDeRisco(risk_level, agora) : null;

  // Monta a consulta com os filtros que valem para TODAS as páginas/lotes.
  // O cursor avança pela mesma ordem (`due_at`, `received_at`) da paginação.
  const montarConsulta = (limiteDaConsulta: number, posicao: CursorPayload | null) => {
    let query = admin
      .from("lgpd_requests")
      .select(
        `
      id,
      organization_id,
      request_type,
      status,
      received_at,
      due_at,
      completed_at,
      contact_id,
      external_customer_id,
      attempts,
      emergency,
      scope,
      error_message,
      organizations!lgpd_requests_organization_id_fkey (
        display_name,
        slug
      )
      `,
      )
      .order("due_at", { ascending: true, nullsFirst: false })
      .order("received_at", { ascending: true })
      .limit(limiteDaConsulta);

    if (status) query = query.eq("status", status);
    if (request_type) query = query.eq("request_type", request_type);
    if (tenant_id) query = query.eq("organization_id", tenant_id);
    // Com filtro de risco, o encerrado sai já na consulta. Tirado só em memória,
    // depois do `limit`, uma página inteira de encerrados voltava vazia com
    // `has_more: false` e escondia o pedido aberto da página seguinte.
    if (risk_level) query = query.not("status", "in", statusEncerradosIn());

    // #6759: o recorte de `due_at` do nível de risco entra ANTES do corte da
    // página. `expired` é exato no SQL; os demais são candidatos que a mesma
    // régua de `computeRiskLevel` confirma em memória, no laço abaixo.
    if (faixaRisco) {
      if (faixaRisco.modo === "exato") {
        query = query.lt("due_at", faixaRisco.antesDe);
      } else {
        if (faixaRisco.antesDe) query = query.lt("due_at", faixaRisco.antesDe);
        // `ok` inclui `due_at` nulo. Quando o cursor já usa `.or`, aplicamos só
        // o `gte`: o cursor com `due_at` não alcança nulos de qualquer forma
        // (contrato da paginação atual), e evita dois `.or` na mesma consulta.
        if (faixaRisco.incluiSemPrazo && !posicao?.due_at) {
          query = query.or(`due_at.is.null,due_at.gte.${faixaRisco.aPartirDe}`);
        } else {
          query = query.gte("due_at", faixaRisco.aPartirDe);
        }
      }
    }

    // Cursor: advance past last seen row
    if (posicao) {
      if (posicao.due_at) {
        query = query.or(
          `due_at.gt.${posicao.due_at},and(due_at.eq.${posicao.due_at},received_at.gt.${posicao.received_at})`,
        );
      } else {
        query = query.gt("received_at", posicao.received_at);
      }
    }

    return query;
  };

  type LinhaDaConsulta = NonNullable<Awaited<ReturnType<typeof montarConsulta>>["data"]>[number];
  const rows: LinhaDaConsulta[] = [];
  let has_more: boolean;

  if (risk_level && faixaRisco) {
    // Pagina em laço até encher a página filtrada (limit + 1 linhas que
    // satisfazem o risco) ou esgotar os candidatos. O corte nunca acontece
    // antes do filtro: cada lote é filtrado pela régua antes de entrar em
    // `rows`.
    let posicao = cursorPayload;
    let encontrouMais = false;

    while (true) {
      const { data: lote, error } = await montarConsulta(LOTE_DE_VARREDURA_DO_RISCO, posicao);
      if (error) {
        return fail("internal_error", error.message, 500, { requestId });
      }

      const recebidas = lote ?? [];
      for (const linha of recebidas) {
        if (encerrados.has(linha.status)) continue;
        if (computeRiskLevel(linha.due_at, linha.received_at, agora) !== risk_level) continue;
        rows.push(linha);
        if (rows.length > limit) {
          encontrouMais = true;
          break;
        }
      }

      if (encontrouMais) break;
      if (recebidas.length < LOTE_DE_VARREDURA_DO_RISCO) break;
      const ultima = recebidas.at(-1);
      if (!ultima) break;
      posicao = {
        due_at: ultima.due_at,
        received_at: ultima.received_at,
        id: ultima.id,
      };
    }

    has_more = encontrouMais;
    if (has_more) rows.length = limit;
  } else {
    const { data, error } = await montarConsulta(limit + 1, cursorPayload);
    if (error) {
      return fail("internal_error", error.message, 500, { requestId });
    }
    const recebidas = data ?? [];
    has_more = recebidas.length > limit;
    rows.push(...(has_more ? recebidas.slice(0, limit) : recebidas));
  }

  // Enrich with risk_level
  type OrgJoin = { display_name: string; slug: string } | { display_name: string; slug: string }[] | null;
  const enriched = rows.map((r) => {
    const rawOrg = r.organizations as OrgJoin;
    const org = Array.isArray(rawOrg) ? (rawOrg[0] ?? null) : rawOrg;
    return {
      ...r,
      organizations: undefined,
      tenant_name: org?.display_name ?? null,
      tenant_slug: org?.slug ?? null,
      // Encerrado (#6752) não tem prazo correndo: mesmo contrato de prazo ausente.
      risk_level: encerrados.has(r.status) ? "ok" : computeRiskLevel(r.due_at, r.received_at, agora),
    };
  });

  // Apply risk_level filter post-enrichment. Encerrado nunca entra num filtro
  // de risco — nem em `ok`, porque não tem risco de prazo algum (#6752).
  const filtered = risk_level
    ? enriched.filter((r) => !encerrados.has(r.status) && r.risk_level === risk_level)
    : enriched;

  const lastRow = filtered.at(-1);
  const nextCursor =
    has_more && lastRow
      ? encodeCursor({
          due_at: lastRow.due_at,
          received_at: lastRow.received_at,
          id: lastRow.id,
        })
      : null;

  // Audit — fire and forget
  void audit({
    action: "platform_admin.lgpd_listed",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    metadata: {
      filters: {
        status: status ?? null,
        request_type: request_type ?? null,
        risk_level: risk_level ?? null,
        tenant_id: tenant_id ?? null,
      },
      result_count: filtered.length,
    },
  });

  return ok(filtered, {
    requestId,
    meta: { has_more: has_more && (!risk_level || filtered.length > 0), cursor: nextCursor },
  });
}
