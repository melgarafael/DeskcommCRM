import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import {
  DesfazerImportacaoErro,
  desfazerImportacao,
  planejarDesfazer,
} from "@/lib/crm-b2b/import-undo";
import {
  fail,
  handleRouteError,
  ok,
  requestIdOf,
  seModuloB2bDesligado,
} from "@/lib/crm-b2b/route-helpers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const STATUS_DO_ERRO = {
  nao_encontrado: 404,
  em_andamento: 409,
  ja_desfeito: 409,
  falha: 500,
} as const;

function respostaDoErro(e: unknown, requestId: string): Response {
  if (e instanceof DesfazerImportacaoErro) {
    const codigo = e.codigo === "nao_encontrado" ? "not_found" : e.codigo === "falha" ? "internal_error" : "state_conflict";
    return fail(codigo, e.message, STATUS_DO_ERRO[e.codigo], { requestId });
  }
  return handleRouteError(e, requestId);
}

/**
 * GET /api/v1/imports/[id]/undo — a PRÉVIA do desfazer (A24): o que sairia e o que ficaria,
 * sem apagar nada. Só administrador, só sessão de pessoa (token de servidor não desfaz).
 */
export async function GET(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "imports",
    role: "admin",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  if (authz.actor.type !== "user") {
    return fail("forbidden", "Só um administrador, pela sessão, desfaz uma importação.", 403, { requestId });
  }
  const { id } = await params;
  try {
    const plano = await planejarDesfazer(createAdminClient(), {
      organizationId: authz.organizationId,
      batchId: id,
    });
    return ok(
      {
        apagaria: {
          contatos: plano.contatos.length,
          pessoas: plano.pessoas.length,
          empresas: plano.empresas.length,
        },
        mantidos: plano.mantidos,
      },
      { requestId },
    );
  } catch (e) {
    return respostaDoErro(e, requestId);
  }
}

/**
 * POST /api/v1/imports/[id]/undo — desfaz a importação: apaga o que o lote CRIOU e que não teve
 * atividade depois, mantém o resto e marca o lote (`undone_at`). Só administrador.
 */
export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "imports",
    role: "admin",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "imports", requestId);
  if (teto) return teto;
  if (authz.actor.type !== "user") {
    return fail("forbidden", "Só um administrador, pela sessão, desfaz uma importação.", 403, { requestId });
  }
  const actorUserId = authz.actor.type === "user" ? authz.actor.id : null;
  const { id } = await params;
  try {
    const resultado = await desfazerImportacao(createAdminClient(), {
      organizationId: authz.organizationId,
      batchId: id,
      userId: authz.actor.id,
    });
    await audit({
      organizationId: authz.organizationId,
      actorUserId,
      action: "imports.undone",
      resourceType: "import_batches",
      resourceId: id,
      requestId,
      metadata: {
        apagados: resultado.apagados,
        mantidos: resultado.mantidos.length,
        motivos: resultado.mantidos.reduce<Record<string, number>>((acc, m) => {
          acc[m.motivo] = (acc[m.motivo] ?? 0) + 1;
          return acc;
        }, {}),
      },
    });
    return ok(resultado, { requestId });
  } catch (e) {
    // Falhou no meio do DELETE: o que já saiu é mutação e também vai para a auditoria.
    if (e instanceof DesfazerImportacaoErro && e.apagados && Object.values(e.apagados).some((n) => n > 0)) {
      await audit({
        organizationId: authz.organizationId,
        actorUserId,
        action: "imports.undone",
        resourceType: "import_batches",
        resourceId: id,
        requestId,
        metadata: { apagados: e.apagados, parcial: true },
      });
    }
    return respostaDoErro(e, requestId);
  }
}
