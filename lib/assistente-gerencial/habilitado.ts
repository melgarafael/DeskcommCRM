import "server-only";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export async function assistenteHabilitado(orgId: string) {
  return (await capacidadesDaOrganizacao(createAdminClient(), orgId)).includes("assistente_do_crm");
}
