import { parametrosDaPagina } from "@/lib/crm-b2b/paginacao-lista";
import { type NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail } from "@/lib/api/wrappers";
import { autorDe, ctxDeToken, existeNaOrganizacao } from "@/lib/api/token-operacao";
import { extractBearer } from "@/lib/mcp/auth";
import { personCreateSchema } from "@/lib/crm-b2b/schemas";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createPersonHandler, listPeopleHandler } from "@/lib/crm-b2b/people-handler";
import {
  ctxFromAuthz,
  handleRouteError,
  ok,
  requestIdOf,
  seModuloB2bDesligado,
} from "@/lib/crm-b2b/route-helpers";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Com Bearer: `mcp:read` e papel `viewer`, o da sessão. */
async function listarPeloToken(req: NextRequest, requestId: string): Promise<Response> {
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "people",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "people_list", requestId);
  if (teto) return teto;

  try {
    const search = req.nextUrl.searchParams.get("search") ?? undefined;
    const limit = Number(req.nextUrl.searchParams.get("limit") ?? "50");
    const pagina = parametrosDaPagina(
      req.nextUrl.searchParams,
      ["updated_at", "full_name"],
      "updated_at",
      "desc",
    );
    const result = await listPeopleHandler(authz.supabase, ctxDeToken(authz, requestId), {
      search,
      limit: pagina?.limit ?? limit,
      pagina,
    });
    return ok(result.people, {
      requestId,
      ...(pagina
        ? {
            meta: {
              total: result.total,
              page: pagina.page,
              page_size: pagina.limit,
              has_more: pagina.page * pagina.limit < (result.total ?? 0),
            },
          }
        : {}),
    });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}

/**
 * Com Bearer: `mcp:write` e papel `agent`, o da sessão (a main abriu esta criação ao atendente em 0dc412c6d). A empresa do corpo (se
 * houver) tem de ser da organização do token.
 */
async function criarPeloToken(req: NextRequest, requestId: string): Promise<Response> {
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "people",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "people_create", requestId);
  if (teto) return teto;

  try {
    const body = await req.json();
    const pessoa = personCreateSchema.safeParse(body);
    const empresaId = pessoa.success ? pessoa.data.company_id : null;
    if (
      empresaId &&
      !(await existeNaOrganizacao(authz.supabase, "companies", authz.organizationId, empresaId))
    ) {
      return fail("not_found", "Empresa não encontrada.", 404, { requestId });
    }
    const data = await createPersonHandler(
      authz.supabase,
      ctxDeToken(authz, requestId),
      autorDe(authz),
      body,
    );
    return ok(data, { requestId, status: 201 });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  if (extractBearer(req.headers.get("authorization"))) return listarPeloToken(req, requestId);
  const authz = await requireRole("viewer", { requestId, resource: "people" });
  if (!authz.ok) return authz.response;

  try {
    const supabase = await createClient();
    const search = req.nextUrl.searchParams.get("search") ?? undefined;
    const limit = Number(req.nextUrl.searchParams.get("limit") ?? "50");
    const pagina = parametrosDaPagina(
      req.nextUrl.searchParams,
      ["updated_at", "full_name"],
      "updated_at",
      "desc",
    );
    const result = await listPeopleHandler(supabase, ctxFromAuthz(authz, requestId), {
      search,
      limit: pagina?.limit ?? limit,
      pagina,
    });
    return ok(result.people, {
      requestId,
      ...(pagina
        ? {
            meta: {
              total: result.total,
              page: pagina.page,
              page_size: pagina.limit,
              has_more: pagina.page * pagina.limit < (result.total ?? 0),
            },
          }
        : {}),
    });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  if (extractBearer(req.headers.get("authorization"))) return criarPeloToken(req, requestId);
  const authz = await requireRole("agent", { requestId, resource: "people" });
  if (!authz.ok) return authz.response;

  try {
    const body = await req.json();
    const supabase = await createClient();
    const data = await createPersonHandler(
      supabase,
      ctxFromAuthz(authz, requestId),
      authz.user.id,
      body,
    );
    return ok(data, { requestId, status: 201 });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}
