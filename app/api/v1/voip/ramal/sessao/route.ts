/**
 * GET /api/v1/voip/ramal/sessao — o que a aba do CRM precisa para virar telefone.
 *
 * Entrega a credencial do NAVEGADOR (`lib/voip/ramais/senha-do-navegador.ts`), que só vale
 * no nosso Asterisk e só para o ramal de quem está logado. A senha do PABX não passa aqui.
 * `null` = esta pessoa não tem telefone agora, e a aba não tenta conectar.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { ramaisDisponiveis } from "@/lib/voip/ramais/modulo";
import { endpointDoNavegador } from "@/lib/voip/ramais/objetos";
import { senhaDoNavegador } from "@/lib/voip/ramais/senha-do-navegador";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  // Quem só acompanha a empresa de outro não atende o telefone dele.
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return authz.response;
  if (!(await ramaisDisponiveis(authz.org.orgId))) return ok(null, { requestId });

  const { data, error } = await createAdminClient()
    .from("voip_ramais")
    .select("id, ramal, credencial_em, situacao")
    .eq("organization_id", authz.org.orgId)
    .eq("user_id", authz.user.id)
    .eq("is_active", true)
    .maybeSingle();
  if (error) return fail("internal_error", "Erro ao consultar o ramal.", 500, { requestId });
  if (!data || data.situacao === "recusado") return ok(null, { requestId });

  return ok(
    {
      ramal: data.ramal,
      usuario: endpointDoNavegador(data.id),
      senha: senhaDoNavegador(env.INTERNAL_SECRET, data.id, data.credencial_em),
      // Vazio = o mesmo endereço do CRM, em /ramal/ws (o proxy leva ao Asterisk).
      endereco: process.env.VOIP_RAMAL_WS_URL?.trim() || null,
    },
    { requestId },
  );
}
