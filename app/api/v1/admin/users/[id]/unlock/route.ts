import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { contaTrancada } from "@/lib/auth/conta-trancada";
import { destrancarLogin } from "@/lib/auth/destrancar-login";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdmin,
  requirePlatformAdminEscrita,
} from "@/lib/auth/requirePlatformAdmin";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function emailDaConta(id: string): Promise<string | null> {
  const { data } = await createAdminClient().auth.admin.getUserById(id);
  return data?.user?.email ?? null;
}

export async function GET(_req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }
  const email = await emailDaConta(id);
  return ok({ login_locked: email ? await contaTrancada(email) : false }, { requestId });
}

export async function POST(_req: NextRequest, { params }: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await params;
  let adminCtx: Awaited<ReturnType<typeof requirePlatformAdminEscrita>>;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const email = await emailDaConta(id);
  if (!email) return fail("not_found", "Usuário não encontrado", 404, { requestId });

  const desfecho = await destrancarLogin(id, email);
  if (desfecho === "falhou") {
    return fail("internal_error", "Não foi possível destrancar agora. Tente de novo.", 500, { requestId });
  }
  if (desfecho === "destrancado") {
    await audit({
      action: "platform_admin.user_login_unlocked",
      actorUserId: adminCtx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "user",
      resourceId: id,
      requestId,
      metadata: {},
    });
  }
  return ok({ user_id: id, unlocked: true }, { requestId });
}
