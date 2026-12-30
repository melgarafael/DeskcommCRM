/** GET /api/v1/voip/ramais — a equipe e o ramal de cada pessoa, para quem administra. */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { COLUNAS_DO_RAMAL, type RamalNaTela } from "@/lib/voip/ramais/guardar";
import { seRamaisDesligados } from "@/lib/voip/ramais/modulo";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "voip_ramais" });
  if (!authz.ok) return authz.response;
  const { orgId } = authz.org;
  const desligado = await seRamaisDesligados(orgId, requestId);
  if (desligado) return desligado;

  const supabase = await createClient();
  const [equipe, ramais] = await Promise.all([
    supabase
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .is("revoked_at", null)
      .in("role", ["agent", "manager", "admin"]),
    supabase.from("voip_ramais").select(COLUNAS_DO_RAMAL).eq("organization_id", orgId),
  ]);
  if (equipe.error || ramais.error) {
    return fail("internal_error", "Erro ao consultar os ramais.", 500, { requestId });
  }
  const ids = (equipe.data ?? []).map((m) => m.user_id);
  const nomes = await nomesDosAtendentes(orgId, ids);
  const doUsuario = new Map(((ramais.data ?? []) as RamalNaTela[]).map((r) => [r.user_id, r]));
  const lista = ids
    .map((id) => ({
      user_id: id,
      nome: rotuloDoMembro({ full_name: nomes.get(id), user_id: id }),
      ramal: doUsuario.get(id) ?? null,
    }))
    .sort((a, b) => a.nome.localeCompare(b.nome));
  return ok(lista, { requestId });
}
