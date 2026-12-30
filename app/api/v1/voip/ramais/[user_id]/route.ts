/** PUT/DELETE /api/v1/voip/ramais/[user_id] — o administrador cuida do ramal de alguém da equipe. */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { apagarRamalDaPessoa, salvarRamalDaPessoa } from "@/lib/voip/ramais/rota";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ user_id: string }> };

async function autorizar(ctx: Ctx) {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return { resposta: authz.response };
  const alvo = z.string().uuid().safeParse((await ctx.params).user_id);
  if (!alvo.success) return { resposta: fail("not_found", "Pessoa não encontrada.", 404, { requestId }) };
  return { alvo: { orgId: authz.org.orgId, userId: alvo.data, autorId: authz.user.id, requestId } };
}

export async function PUT(req: NextRequest, ctx: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const r = await autorizar(ctx);
  return r.alvo ? salvarRamalDaPessoa(req, r.alvo) : r.resposta;
}

export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const r = await autorizar(ctx);
  return r.alvo ? apagarRamalDaPessoa(r.alvo) : r.resposta;
}
