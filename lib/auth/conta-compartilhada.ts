import type { SupabaseClient } from "@supabase/supabase-js";

export async function contasCompartilhadas(
  admin: SupabaseClient,
  orgId: string,
  userIds: string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const [daInstalacao, deOutraOrganizacao] = await Promise.all([
    admin.from("platform_admins").select("user_id").in("user_id", userIds).is("revoked_at", null),
    admin
      .from("user_organizations")
      .select("user_id")
      .in("user_id", userIds)
      .neq("organization_id", orgId)
      .is("revoked_at", null),
  ]);
  const erro = daInstalacao.error ?? deOutraOrganizacao.error;
  if (erro) throw new Error(`leitura dos vínculos da conta falhou: ${erro.message}`);
  return new Set([...(daInstalacao.data ?? []), ...(deOutraOrganizacao.data ?? [])].map((l) => l.user_id as string));
}
