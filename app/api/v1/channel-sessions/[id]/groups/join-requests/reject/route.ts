/**
 * POST /api/v1/channel-sessions/[id]/groups/join-requests/reject — recusa UM
 * pedido pendente escolhido explicitamente pelo `requester_id` que está na
 * lista de pendentes (#6346).
 *
 * É decisão humana/tela: NÃO existe recusa inferida por telefone. Se o
 * `requester_id` não está mais entre os pendentes, nada é recusado (409) —
 * isso impede que um id velho ou errado tire outra pessoa da fila.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import { criarDepsDeEntrada, recusarPedidoExplicito } from "@/lib/grupos/entrada";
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
} from "../../_entrada-comum";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  group_chat_id: groupChatIdSchema,
  requester_id: z.string().regex(/^[\d-]+@(lid|c\.us|s\.whatsapp\.net)$/),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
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
      const pedido = await recusarPedidoExplicito(criarDepsDeEntrada(authz.supabase), {
        organizationId: authz.organizationId,
        channelSessionId: id.data,
        groupChatId: corpo.data.group_chat_id,
        requesterId: corpo.data.requester_id,
        ator: {
          userId: authz.actor.type === "user" ? authz.actor.id : null,
          apiTokenId: authz.apiTokenId ?? null,
        },
        requestId,
      });
      return ok({ recusado: { requester_id: pedido.requesterId, lid: pedido.lid, phone: pedido.phone } }, { requestId });
    } catch (err) {
      return falhaDeEntrada(err, requestId);
    }
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  try {
    const pedido = await recusarPedidoExplicito(criarDepsDeEntrada(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: corpo.data.group_chat_id,
      requesterId: corpo.data.requester_id,
      ator: { userId: authz.user.id, apiTokenId: null },
      requestId,
    });
    return ok({ recusado: { requester_id: pedido.requesterId, lid: pedido.lid, phone: pedido.phone } }, { requestId });
  } catch (err) {
    return falhaDeEntrada(err, requestId);
  }
}
