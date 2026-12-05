import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O Scraper é MÓDULO OPCIONAL da instalação, desligado por padrão
 * (`lib/instalacao/modulos.ts`), no mesmo desenho do Cold Call. Desligado, as
 * rotas de `/api/v1/scraper` respondem 404, como uma rota nunca instalada. As
 * rotas chamam isto DEPOIS de autorizar, para quem não está logado receber o 401
 * de sempre e não descobrir pelo código se o módulo está ligado.
 */
export async function seScraperDesligado(requestId: string, orgId: string): Promise<Response | null> {
  if (await moduloLigado(createAdminClient(), "scraper", orgId)) return null;
  return fail("not_found", "Not found.", 404, { requestId });
}
