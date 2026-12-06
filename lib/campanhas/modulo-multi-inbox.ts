import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O Multi-inbox é MÓDULO OPCIONAL da instalação, desligado por padrão
 * (`lib/instalacao/modulos.ts`), no mesmo desenho do Cold Call. Desligado, a
 * rota `/api/v1/multi-inbox` responde 404, como uma rota nunca instalada. Quem
 * chama faz isto DEPOIS de autorizar, para quem não está logado receber o 401 de
 * sempre e não descobrir pelo código se o módulo está ligado.
 *
 * O motor (`lib/campanhas/rodada.ts`) NÃO consulta o módulo: campanha já criada
 * com `metas_por_inbox` continua andando se o módulo for desligado depois —
 * desligar a tela não pode largar uma fila no meio.
 */
export async function seMultiInboxDesligado(requestId: string, orgId: string): Promise<Response | null> {
  if (await moduloLigado(createAdminClient(), "multi_inbox", orgId)) return null;
  return fail("not_found", "Not found.", 404, { requestId });
}
