/**
 * GET /api/v1/admin/incidents (S-11.11)
 *
 * Lists incidents cross-tenant. Requires platform admin.
 * Filters: status (default 'open'), severity, tenant_id.
 * Cursor-based pagination by (created_at desc, id).
 */
import { type NextRequest } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdmin,
} from "@/lib/auth/requirePlatformAdmin";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { compararPorSeveridade, type ChaveDeSeveridade } from "@/lib/incidents/severidade";

/** O PostgREST corta toda resposta em `max_rows` (1000 no self-host). */
const FATIA_DO_POSTGREST = 1000;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const querySchema = z.object({
  status: z.enum(["open", "acknowledged", "resolved"]).default("open"),
  severity: z.enum(["info", "warning", "critical"]).optional(),
  tenant_id: z.string().uuid().optional(),
  cursor: z.string().optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  order_by: z.enum(["created_at", "type", "severity"]).optional(),
  order_dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

interface CursorPayload {
  created_at: string;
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
// GET /api/v1/admin/incidents
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest) {
  const requestId = randomUUID();

  let adminCtx: Awaited<ReturnType<typeof requirePlatformAdmin>>;
  try {
    adminCtx = await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) {
    return fail("validation_error", "Invalid query params", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const {
    status,
    severity,
    tenant_id,
    cursor,
    limit,
    page: pagina,
    order_by,
    order_dir,
  } = parsed.data;
  if ((pagina !== undefined && cursor) || (pagina === undefined && (order_by || order_dir))) {
    return fail("validation_error", "Invalid query params", 400, { requestId });
  }
  const admin = createAdminClient();
  const cursorPayload = cursor ? decodeCursor(cursor) : null;

  const COLUNAS = `id, organization_id, type, severity, payload, status,
        acknowledged_at, acknowledged_by, resolved_at, resolved_by,
        resolution_note, created_at, updated_at,
        organizations!incidents_organization_id_fkey(display_name, slug)`;
  // Um ponto só para os filtros: a consulta de dados, a contagem e a leitura de
  // chaves da ordem por severidade precisam recortar o MESMO conjunto, senão a
  // página e o total passam a falar de listas diferentes.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- builder do PostgREST, tipado pelo chamador
  const aplicarFiltros = <B extends { eq: any }>(query: B): B => {
    let q = query.eq("status", status);
    if (severity) q = q.eq("severity", severity);
    if (tenant_id) q = q.eq("organization_id", tenant_id);
    return q;
  };

  const montarQuery = (paginaDaConsulta?: number) => {
    let query = aplicarFiltros(
      admin
        .from("incidents")
        .select(COLUNAS, paginaDaConsulta !== undefined ? { count: "exact" } : undefined),
    );
    if (paginaDaConsulta !== undefined) {
      const campo = order_by ?? "created_at";
      const ascendente = order_dir ? order_dir === "asc" : false;
      query = query
        .order(campo, { ascending: ascendente })
        .order("id", { ascending: true })
        .range((paginaDaConsulta - 1) * limit, paginaDaConsulta * limit - 1);
    } else {
      query = query
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      if (cursorPayload)
        query = query.or(
          `created_at.lt.${cursorPayload.created_at},and(created_at.eq.${cursorPayload.created_at},id.lt.${cursorPayload.id})`,
        );
    }
    return query;
  };
  let paginaRespondida = pagina;
  let totalContado: number | null = null;
  if (paginaRespondida !== undefined) {
    const resultado = await aplicarFiltros(
      admin.from("incidents").select("id", { count: "exact", head: true }),
    );
    if (resultado.error || resultado.count === null)
      return fail("internal_error", "Failed to count incidents", 500, { requestId });
    totalContado = resultado.count;
    paginaRespondida = Math.min(paginaRespondida, Math.max(1, Math.ceil(totalContado / limit)));
  }

  // Ordem por severidade: `severity` é texto e o PostgREST ordenaria
  // alfabeticamente (critical < info < warning), deixando o crítico por último
  // no descendente. Lemos as chaves em fatias (o PostgREST corta em max_rows),
  // ordenamos pela GRAVIDADE e cortamos a página; a hidratação vem por id.
  let idsPorSeveridade: string[] | null = null;
  if (paginaRespondida !== undefined && order_by === "severity") {
    const chaves: ChaveDeSeveridade[] = [];
    for (let de = 0; ; de += FATIA_DO_POSTGREST) {
      const { data: lote, error } = await aplicarFiltros(
        admin.from("incidents").select("id, severity"),
      )
        .order("severity", { ascending: true })
        .order("id", { ascending: true })
        .range(de, de + FATIA_DO_POSTGREST - 1);
      if (error) return fail("internal_error", "Failed to fetch incidents", 500, { requestId });
      const linhas = (lote ?? []) as ChaveDeSeveridade[];
      chaves.push(...linhas);
      if (linhas.length < FATIA_DO_POSTGREST) break;
    }
    // Mesmo default das outras colunas: sem `order_dir`, descendente — aqui,
    // crítico primeiro.
    chaves.sort(compararPorSeveridade(order_dir === "asc" ? "asc" : "desc"));
    const inicio = (paginaRespondida - 1) * limit;
    idsPorSeveridade = chaves.slice(inicio, inicio + limit).map((c) => c.id);
  }

  const { data, error, count } =
    idsPorSeveridade !== null && idsPorSeveridade.length === 0
      ? { data: [] as never[], error: null, count: null }
      : idsPorSeveridade !== null
        ? await aplicarFiltros(admin.from("incidents").select(COLUNAS)).in("id", idsPorSeveridade)
        : await montarQuery(paginaRespondida);
  if (error) return fail("internal_error", "Failed to fetch incidents", 500, { requestId });
  // A contagem da consulta de dados é a mais recente, se disponível.
  const totalDaPagina = count ?? totalContado ?? 0;

  let rows = data ?? [];
  if (idsPorSeveridade !== null) {
    // `.in()` devolve na ordem do banco; a ordem que vale é a do corte.
    const porId = new Map(rows.map((r) => [r.id, r]));
    rows = idsPorSeveridade.flatMap((id) => {
      const r = porId.get(id);
      return r ? [r] : [];
    });
  }
  const totalPages =
    paginaRespondida !== undefined ? Math.max(1, Math.ceil(totalDaPagina / limit)) : 1;
  const has_more =
    paginaRespondida !== undefined ? paginaRespondida < totalPages : rows.length > limit;
  const page = paginaRespondida !== undefined ? rows : has_more ? rows.slice(0, limit) : rows;

  const nextCursor =
    paginaRespondida === undefined && has_more && page.length > 0
      ? encodeCursor({
          created_at: page[page.length - 1]!.created_at,
          id: page[page.length - 1]!.id,
        })
      : null;

  const shaped = page.map((row) => {
    const org = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
    return {
      ...row,
      organizations: undefined,
      tenant_name: org?.display_name ?? null,
      tenant_slug: org?.slug ?? null,
    };
  });

  void audit({
    action: "platform_admin.incidents_listed",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    requestId,
    bypassedRls: true,
    metadata: { status, severity, tenant_id, count: shaped.length },
  });

  // `meta` vai como OPÇÃO do ok(), não dentro do payload. Passar
  // `ok({ data, meta })` produzia o corpo aninhado `{ data: { data, meta } }`;
  // o hook então lia `page.data` como se fosse a lista e recebia o objeto
  // envelope, renderizando uma linha fantasma sem `created_at`. Aí
  // `formatDistanceToNow(new Date(undefined))` estourava RangeError e a página
  // inteira caía no error boundary — o digest que o usuário via no lugar da
  // tabela, mesmo com zero incidentes cadastrados.
  return ok(shaped, {
    requestId,
    meta:
      paginaRespondida === undefined
        ? { has_more, cursor: nextCursor }
        : {
            has_more,
            cursor: null,
            page: paginaRespondida,
            page_size: limit,
            total: totalDaPagina,
            total_pages: totalPages,
          },
  });
}
