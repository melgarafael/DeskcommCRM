/**
 * POST /api/v1/admin/tenants/[id]/owner-invite — reenvia o convite do dono (#7208).
 *
 * Só enquanto ninguém assumiu a empresa (vínculo provisório). Não reativa nada:
 * a empresa suspensa à espera do primeiro pagamento continua suspensa. O corpo
 * traz só `email`; o papel é sempre `admin`, decidido em `lib/team/convite-do-dono.ts`.
 */
import { type NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { lerSituacaoDoDono } from "@/lib/cobranca/situacao-do-dono";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { reenviarConviteDoDono } from "@/lib/team/convite-do-dono";

const bodySchema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const requestId = randomUUID();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("not_found", "Tenant not found", 404, { requestId });
  }

  const supportDenied = await requireSupportWrite(id);
  if (supportDenied) return supportDenied;

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Informe um e-mail válido.", 400, { requestId });
  }
  const { email } = parsed.data;
  const { user } = adminCtx;
  if (email === user.email?.trim().toLowerCase()) {
    return fail("validation_failed", "Este e-mail é o seu. Informe o e-mail do dono.", 400, {
      requestId,
    });
  }

  const admin = createAdminClient();
  try {
    const situacao = await lerSituacaoDoDono(admin, id);
    if (!situacao) return fail("not_found", "Tenant not found", 404, { requestId });
    if (!situacao.donoPendente) {
      return fail(
        "state_conflict",
        "O dono já assumiu esta empresa. Para convidar outras pessoas, use a Equipe.",
        409,
        { requestId },
      );
    }
    if (!situacao.aceitaConvite) {
      return fail(
        "state_conflict",
        "Esta empresa não aceita convites agora. Reative a empresa antes de reenviar.",
        409,
        { requestId },
      );
    }

    const enviado = await reenviarConviteDoDono(admin, {
      organizationId: id,
      orgName: situacao.nome,
      email,
      actorId: user.id,
      actorName: user.user_metadata?.full_name ?? user.email ?? "Administrador",
      requestId,
    });
    await audit({
      action: "tenant.owner_invite_resent",
      actorUserId: user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      organizationId: id,
      resourceType: "organization",
      resourceId: id,
      requestId,
      metadata: {
        invite_id: enviado.convite.id,
        email,
        email_dispatched: enviado.email_dispatched,
        email_changed: enviado.trocouDeEmail,
        revoked_invites: enviado.revogados,
      },
    });
    return ok(
      {
        email,
        accept_url: enviado.accept_url,
        expires_at: enviado.convite.expires_at,
        email_dispatched: enviado.email_dispatched,
      },
      { requestId },
    );
  } catch (err) {
    logger.error("admin.tenants.owner_invite_falhou", {
      organization_id: id,
      request_id: requestId,
      causa: err instanceof Error ? err.message : String((err as { message?: unknown })?.message),
    });
    return fail("internal_error", "Não foi possível reenviar o convite. Tente de novo.", 500, {
      requestId,
    });
  }
}
