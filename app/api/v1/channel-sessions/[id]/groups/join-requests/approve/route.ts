/**
 * POST /api/v1/channel-sessions/[id]/groups/join-requests/approve — aprova o
 * pedido pendente que confere com o telefone (#6346).
 *
 * REGRA DURA: o número é conferido pelo `phone` derivado do `pn` (mesmo que o
 * membro chegue como `@lid`). Se NENHUM pedido pendente confere, ou se mais de
 * um confere, a rota NÃO age — não aprova e NUNCA recusa: o pedido continua
 * pendente para uma pessoa decidir. A resposta 409 explica isso à automação.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireRole } from "@/lib/auth/require-role";
import {
  aprovarPedidoPorTelefone,
  criarDepsDeEntrada,
  normalizarTelefoneDeEntrada,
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
} from "../../_entrada-comum";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  group_chat_id: groupChatIdSchema,
  phone: z.string().trim().refine((v) => normalizarTelefoneDeEntrada(v) !== null, {
    message: "telefone inválido",
  }),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const semSuporte = await requireSupportWrite();
  if (semSuporte) return semSuporte;
  const id = idDaSessaoSchema.safeParse((await ctx.params).id);
  if (!id.success) return idInvalido(requestId);
  const corpo = corpoSchema.safeParse(await lerJson(req));
  if (!corpo.success) return corpoJsonInvalido(requestId);
  const telefone = normalizarTelefoneDeEntrada(corpo.data.phone)!;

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
      const pedido = await aprovarPedidoPorTelefone(criarDepsDeEntrada(authz.supabase), {
        organizationId: authz.organizationId,
        channelSessionId: id.data,
        groupChatId: corpo.data.group_chat_id,
        telefone,
        ator: {
          userId: authz.actor.type === "user" ? authz.actor.id : null,
          apiTokenId: authz.apiTokenId ?? null,
        },
        requestId,
      });
      return ok(
        {
          aprovado: {
            requester_id: pedido.requesterId,
            requester_pn: pedido.requesterPn,
            lid: pedido.lid,
            phone: pedido.phone,
            request_method: pedido.requestMethod,
          },
        },
        { requestId },
      );
    } catch (err) {
      return falhaDeEntrada(err, requestId);
    }
  }

  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  try {
    const pedido = await aprovarPedidoPorTelefone(criarDepsDeEntrada(createAdminClient()), {
      organizationId: authz.org.orgId,
      channelSessionId: id.data,
      groupChatId: corpo.data.group_chat_id,
      telefone,
      ator: { userId: authz.user.id, apiTokenId: null },
      requestId,
    });
    return ok(
      {
        aprovado: {
          requester_id: pedido.requesterId,
          requester_pn: pedido.requesterPn,
          lid: pedido.lid,
          phone: pedido.phone,
          request_method: pedido.requestMethod,
        },
      },
      { requestId },
    );
  } catch (err) {
    return falhaDeEntrada(err, requestId);
  }
}
