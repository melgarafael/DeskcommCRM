/**
 * GET/PUT /api/v1/channel-sessions/[id]/groups/membership-approval — liga ou
 * desliga a exigência de aprovação de entrada do grupo (#6346).
 *
 * Gerente ou administrador; token `dsk_…` exige `mcp:read` (GET) ou
 * `mcp:write` (PUT). A organização vem da autenticação, nunca do body. A
 * escrita confirma relendo o estado no WhatsApp: `true` só quando o valor
 * pedido está de fato gravado.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import {
  criarDepsDeEntrada,
  definirAprovacaoDeEntradaDoGrupo,
  lerAprovacaoDeEntradaDoGrupo,
} from "@/lib/grupos/entrada";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { extractBearer } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  corpoJsonInvalido,
  falhaDeEntrada,
  groupChatIdSchema,
  idDaSessaoSchema,
  idInvalido,
  lerJson,
} from "../_entrada-comum";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  group_chat_id: groupChatIdSchema,
  new_members_approval_required: z.boolean(),
});

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const id = idDaSessaoSchema.safeParse((await ctx.params).id);
  if (!id.success) return idInvalido(requestId);
  const groupChatId = groupChatIdSchema.safeParse(new URL(req.url).searchParams.get("group_chat_id"));
  if (!groupChatId.success) return fail("validation_error", "group_chat_id inválido", 400, { requestId });

  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_session_groups",
      role: "manager",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "channel_session_groups", requestId);
    if (teto) return teto;
    try {
      const exigir = await lerAprovacaoDeEntradaDoGrupo(criarDepsDeEntrada(authz.supabase), {
        organizationId: authz.organizationId,
        channelSessionId: id.data,
        groupChatId: groupChatId.data,
        ator: {
          userId: authz.actor.type === "user" ? authz.actor.id : null,
          apiTokenId: authz.apiTokenId ?? null,
        },
        requestId,
      });
      return ok({ new_members_approval_required: exigir }, { requestId });
    } catch (err) {
      return falhaDeEntrada(err, requestId);
    }
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  try {
    const exigir = await lerAprovacaoDeEntradaDoGrupo(criarDepsDeEntrada(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: groupChatId.data,
      ator: { userId: authz.user.id, apiTokenId: null },
      requestId,
    });
    return ok({ new_members_approval_required: exigir }, { requestId });
  } catch (err) {
    return falhaDeEntrada(err, requestId);
  }
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const semSuporte = await requireSupportWrite();
  if (semSuporte) return semSuporte;
  const id = idDaSessaoSchema.safeParse((await ctx.params).id);
  if (!id.success) return idInvalido(requestId);
  const corpo = corpoSchema.safeParse(await lerJson(req));
  if (!corpo.success) return corpoJsonInvalido(requestId);

  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_session_groups",
      role: "manager",
      scope: "mcp:write",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "channel_session_groups", requestId);
    if (teto) return teto;
    try {
      const exigir = await definirAprovacaoDeEntradaDoGrupo(criarDepsDeEntrada(authz.supabase), {
        organizationId: authz.organizationId,
        channelSessionId: id.data,
        groupChatId: corpo.data.group_chat_id,
        exigir: corpo.data.new_members_approval_required,
        ator: {
          userId: authz.actor.type === "user" ? authz.actor.id : null,
          apiTokenId: authz.apiTokenId ?? null,
        },
        requestId,
      });
      return ok({ new_members_approval_required: exigir }, { requestId });
    } catch (err) {
      return falhaDeEntrada(err, requestId);
    }
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  try {
    const exigir = await definirAprovacaoDeEntradaDoGrupo(criarDepsDeEntrada(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: corpo.data.group_chat_id,
      exigir: corpo.data.new_members_approval_required,
      ator: { userId: authz.user.id, apiTokenId: null },
      requestId,
    });
    return ok({ new_members_approval_required: exigir }, { requestId });
  } catch (err) {
    return falhaDeEntrada(err, requestId);
  }
}
