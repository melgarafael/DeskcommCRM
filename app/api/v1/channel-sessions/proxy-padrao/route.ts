import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET/PUT /api/v1/channel-sessions/proxy-padrao — proxy padrão da EMPRESA
 * (#4916, F4).
 *
 * Vale para os números que não têm proxy próprio: conexões novas, e a próxima
 * reconexão de cada número existente. NÃO reinicia sessão nenhuma ao salvar —
 * derrubar todos os números `WORKING` da instalação por um clique em
 * Configurações não é o que a tela promete.
 *
 * A leitura nunca devolve a senha (`tem_senha`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  lerProxyPadraoDaEmpresa,
  salvarProxyPadraoDaEmpresa,
} from "@/lib/channels/proxy-configurado";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const informado = z.object({
  endereco: z.string().max(300),
  usuario: z.string().max(200).nullable().optional(),
  senha: z.string().max(200).nullable().optional(),
});
const corpo = z.union([z.object({ remover: z.literal(true) }), informado]);

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const proxy = await lerProxyPadraoDaEmpresa(createAdminClient(), auth.org.orgId);
  return ok({ proxy }, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const parsed = corpo.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Informe o endereço do proxy ou peça para removê-lo.", 422, { requestId });
  }
  const entrada = "remover" in parsed.data ? null : parsed.data;
  const salvo = await salvarProxyPadraoDaEmpresa(createAdminClient(), auth.org.orgId, entrada);
  if (!salvo) return fail("not_found", "Organização não encontrada.", 404, { requestId });
  if ("erro" in salvo) return fail("validation_failed", salvo.erro, 422, { requestId });

  void audit({
    action: "organization.proxy_default_updated",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "organization",
    resourceId: auth.org.orgId,
    requestId,
    metadata: {
      servidor: salvo.proxy?.servidor ?? null,
      esquema: salvo.proxy?.scheme ?? null,
      tem_senha: salvo.proxy?.tem_senha ?? false,
    },
  });
  return ok({ proxy: salvo.proxy }, { requestId });
}
