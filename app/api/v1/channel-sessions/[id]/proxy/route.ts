import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET/PATCH /api/v1/channel-sessions/[id]/proxy — proxy de saída DESTE número
 * (#4916, F1), com o padrão da empresa como fallback (F4).
 *
 * GET devolve o que está no número, o padrão da empresa e o efetivo — sempre
 * sem a senha (`tem_senha` no lugar).
 *
 * PATCH grava o proxy do número (`{ endereco, usuario?, senha?, confirmar_reconexao? }`)
 * ou o remove (`{ remover: true }`). Num canal `WORKING`, a sessão só é
 * reconfigurada com `confirmar_reconexao: true`: sem isso a escolha fica salva
 * e vale na próxima reconexão, porque o PUT do transporte reinicia a sessão.
 *
 * Admin only, como o cartão em que a tela vive. organization_id vem da sessão.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  lerProxyDoCanalConfigurado,
  salvarProxyDoCanal,
} from "@/lib/channels/proxy-configurado";
import { lerSaidaDoCanal } from "@/lib/channels/saida-pelo-proxy";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

const informado = z.object({
  endereco: z.string().max(300),
  usuario: z.string().max(200).nullable().optional(),
  senha: z.string().max(200).nullable().optional(),
  confirmar_reconexao: z.boolean().optional(),
});
const corpo = z.union([
  z.object({ remover: z.literal(true), confirmar_reconexao: z.boolean().optional() }),
  informado,
]);

export async function GET(req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });
  const db = createAdminClient();
  const estado = await lerProxyDoCanalConfigurado(db, auth.org.orgId, id);
  if (!estado) return fail("not_found", "Canal não encontrado.", 404, { requestId });
  // #4916 F5: a última saída MEDIDA (IP + cidade) e só ela — ler o metadata de
  // novo, aqui, em vez de mexer na régua do #5829. Nenhum serviço de
  // geolocalização é chamado nesta leitura. Medição de outro proxy não volta.
  const saida = await lerSaidaDoCanal(db, auth.org.orgId, id, estado.efetivo);
  return ok({ ...estado, saida }, { requestId });
}

export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", "Canal inválido.", 422, { requestId });

  const parsed = corpo.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Informe o endereço do proxy ou peça para removê-lo.", 422, { requestId });
  }
  const entrada = "remover" in parsed.data ? null : parsed.data;
  const confirmar = parsed.data.confirmar_reconexao ?? false;

  const salvo = await salvarProxyDoCanal(createAdminClient(), auth.org.orgId, id, entrada, confirmar);
  if (!salvo) return fail("not_found", "Canal não encontrado.", 404, { requestId });
  if ("erro" in salvo) return fail("validation_failed", salvo.erro, 422, { requestId });

  void audit({
    action: "channel.proxy_updated",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    // O endereço não é segredo; a senha não entra aqui em nenhuma hipótese.
    metadata: {
      origem: salvo.origem,
      servidor: salvo.efetivo?.servidor ?? null,
      esquema: salvo.efetivo?.scheme ?? null,
      tem_senha: salvo.efetivo?.tem_senha ?? false,
      aplicado: salvo.aplicado,
      motivo: salvo.motivo,
    },
  });
  return ok(salvo, { requestId });
}
