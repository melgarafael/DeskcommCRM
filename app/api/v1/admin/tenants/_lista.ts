/**
 * O NÚCLEO da listagem de tenants — a ÚNICA resposta para a pergunta "quais
 * instalações existem, filtradas assim" (issue #2777).
 *
 * ─── Por que isto saiu da rota ─────────────────────────────────────────────
 *
 * A rota `GET /api/v1/admin/tenants` e a rota `GET /api/v1/admin/tenants/export`
 * precisam devolver o MESMO conjunto para a MESMA query. Duas cópias do `WHERE`
 * seriam o anti-pattern nº 2 do CLAUDE.md (duplicação sem source of truth
 * declarado) com consequência medida: um filtro consertado num arquivo e não no
 * outro, e o arquivo CSV passando a mentir sobre o que a tela mostra — sem que
 * nenhum dos dois testes ficasse vermelho.
 *
 * Da mesma ideia de `app/api/v1/contacts/_handler.ts`: quem lê é UM, e a rota
 * de export é só outro formato de escrita do mesmo leitor.
 *
 * ─── O que NÃO muda ────────────────────────────────────────────────────────
 *
 * Nada. É o mesmo código que estava no `GET` da listagem, movido: mesmos
 * predicados (`onboarding` é estado DERIVADO, `q` é `ilike` em três colunas),
 * mesma ordenação (`created_at` desc, `id` desc), mesma paginação por cursor e
 * mesmo `limit + 1` que prova `has_more`.
 */
import { z } from "zod";

import type { AdminTenantRow } from "@/hooks/useAdminTenants";
import type { createAdminClient } from "@/lib/supabase/admin";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const querySchema = z.object({
  q: z.string().optional(),
  status: z.enum(["active", "suspended", "onboarding", "redacted"]).optional(),
  cursor: z.string().optional(),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  order_by: z.enum(["slug", "display_name", "created_at"]).optional(),
  order_dir: z.enum(["asc", "desc"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type StatusDeTenant = z.infer<typeof querySchema>["status"];

export interface FiltrosDeTenants {
  q?: string;
  status?: StatusDeTenant;
  cursor?: string;
  limit: number;
  page?: number;
  order_by?: "slug" | "display_name" | "created_at";
  order_dir?: "asc" | "desc";
}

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
// A leitura
// ---------------------------------------------------------------------------

export interface PaginaDeTenants {
  page: AdminTenantRow[];
  has_more: boolean;
  nextCursor: string | null;
  /** O erro do PostgREST, quando houver — quem chama decide o status. */
  error: { message: string } | null;
  total?: number;
  pagina?: number;
  total_de_paginas?: number;
}

export async function listarTenants(
  admin: ReturnType<typeof createAdminClient>,
  filtros: FiltrosDeTenants,
): Promise<PaginaDeTenants> {
  const { q, status, cursor, limit, page: pagina, order_by, order_dir } = filtros;
  const cursorPayload = cursor ? decodeCursor(cursor) : null;
  const colunas = `id, slug, display_name, legal_name, cnpj, status, onboarded_at,
    suspended_at, suspended_kind, created_at,
    user_count:user_organizations!user_organizations_organization_id_fkey(count),
    conversations_count:conversations!conversations_organization_id_fkey(count)`;
  const montarQuery = (head: boolean) => {
    let query = admin
      .from("organizations")
      .select(
        head ? "id" : colunas,
        head
          ? { count: "exact", head: true }
          : pagina !== undefined
            ? { count: "exact" }
            : undefined,
      );
    if (status === "onboarding") query = query.eq("status", "active").is("onboarded_at", null);
    else if (status) query = query.eq("status", status);
    // PostgREST rejeita casts (`::text`) dentro de `or` (PGRST100) — e `slug`
    // já é text; o cast era tanto um erro de sintaxe quanto redundante (#6521).
    if (q) query = query.or(`display_name.ilike.%${q}%,slug.ilike.%${q}%,cnpj.ilike.%${q}%`);
    return query;
  };
  let paginaRespondida = pagina;
  let totalContado: number | null = null;
  if (paginaRespondida !== undefined) {
    const contagem = await montarQuery(true);
    if (contagem.error || contagem.count === null)
      return {
        page: [],
        has_more: false,
        nextCursor: null,
        error: contagem.error ?? { message: "Não foi possível contar tenants" },
      };
    totalContado = contagem.count;
    paginaRespondida = Math.min(paginaRespondida, Math.max(1, Math.ceil(totalContado / limit)));
  }
  let query = montarQuery(false);
  if (paginaRespondida !== undefined) {
    const campo = order_by ?? "created_at";
    const ascendente = order_dir ? order_dir === "asc" : false;
    query = query
      .order(campo, { ascending: ascendente })
      .order("id", { ascending: true })
      .range((paginaRespondida - 1) * limit, paginaRespondida * limit - 1);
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
  const { data, error, count } = await query;
  if (error) return { page: [], has_more: false, nextCursor: null, error };
  const total = count ?? totalContado ?? 0;
  const totalDePaginas = paginaRespondida !== undefined ? Math.max(1, Math.ceil(total / limit)) : 1;

  const rows = (data ?? []) as unknown as AdminTenantRow[];
  const has_more =
    paginaRespondida !== undefined ? paginaRespondida < totalDePaginas : rows.length > limit;
  const page = paginaRespondida !== undefined ? rows : has_more ? rows.slice(0, limit) : rows;

  const lastRow = page.at(-1);
  const nextCursor =
    paginaRespondida === undefined && has_more && lastRow
      ? encodeCursor({ created_at: lastRow.created_at, id: lastRow.id })
      : null;

  return {
    page,
    has_more,
    nextCursor,
    error: null,
    ...(paginaRespondida === undefined
      ? {}
      : { total, pagina: paginaRespondida, total_de_paginas: totalDePaginas }),
  };
}
