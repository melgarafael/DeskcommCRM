/**
 * GET /api/v1/channel-sessions/[id]/groups/join-requests — os pedidos de
 * entrada PENDENTES no grupo (#6346).
 *
 * Só lê: nunca aprova nem recusa. Cada item traz `requester_id` (o `@lid` que
 * o canal usa para decidir), `lid`, `phone` (quando há `requesterPn` que prove o
 * telefone), `request_method` e `timestamp`. Leitura de gerente/admin, por
 * sessão ou token `dsk_…` com `mcp:read`.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import { criarDepsDeEntrada, listarPedidosDeEntrada } from "@/lib/grupos/entrada";
import { extractBearer } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  falhaDeEntrada,
  groupChatIdSchema,
  idDaSessaoSchema,
  idInvalido,
} from "../_entrada-comum";

export const dynamic = "force-dynamic";

function respostaPedido(pedido: {
  requesterId: string;
  requesterPn: string | null;
  lid: string | null;
  phone: string | null;
  requestMethod: string | null;
  timestamp: number | null;
}) {
  return {
    requester_id: pedido.requesterId,
    requester_pn: pedido.requesterPn,
    lid: pedido.lid,
    phone: pedido.phone,
    request_method: pedido.requestMethod,
    timestamp: pedido.timestamp,
  };
}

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
      const pedidos = await listarPedidosDeEntrada(criarDepsDeEntrada(authz.supabase), {
        organizationId: authz.organizationId,
        channelSessionId: id.data,
        groupChatId: groupChatId.data,
        ator: {
          userId: authz.actor.type === "user" ? authz.actor.id : null,
          apiTokenId: authz.apiTokenId ?? null,
        },
        requestId,
      });
      return ok({ group_chat_id: groupChatId.data, pedidos: pedidos.map(respostaPedido) }, { requestId });
    } catch (err) {
      return falhaDeEntrada(err, requestId);
    }
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  try {
    const pedidos = await listarPedidosDeEntrada(criarDepsDeEntrada(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: groupChatId.data,
      ator: { userId: authz.user.id, apiTokenId: null },
      requestId,
    });
    return ok({ group_chat_id: groupChatId.data, pedidos: pedidos.map(respostaPedido) }, { requestId });
  } catch (err) {
    return falhaDeEntrada(err, requestId);
  }
}
