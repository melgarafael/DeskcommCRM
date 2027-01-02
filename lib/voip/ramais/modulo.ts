/**
 * O RAMAL POR PESSOA ESTÁ DISPONÍVEL PARA ESTA EMPRESA?
 *
 * Duas condições, e as duas são necessárias: o recurso `ramais` ligado (a instalação é o
 * teto, a empresa pode ter exceção — `lib/instalacao/modulos.ts`) e um Asterisk que
 * responde. Oferecer "Meu ramal" sem Asterisk seria um formulário que não liga em nada.
 */
import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { asteriskNoAr } from "@/lib/voip/asterisk-no-ar";

export async function ramaisDisponiveis(organizationId: string): Promise<boolean> {
  return (await moduloLigado(createAdminClient(), "ramais", organizationId)) && (await asteriskNoAr());
}

/** 404 para quem não tem o recurso, como as demais rotas de módulo. Chamar DEPOIS de autorizar. */
export async function seRamaisDesligados(organizationId: string, requestId: string): Promise<Response | null> {
  if (await moduloLigado(createAdminClient(), "ramais", organizationId)) return null;
  return fail("not_found", "Not found.", 404, { requestId });
}
