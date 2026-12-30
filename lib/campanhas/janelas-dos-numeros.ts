/**
 * As janelas dos números de uma campanha, para a confirmação de "Iniciar envio"
 * dizer se ela sai agora ou espera (#6145). A conta é de `previsao-de-envio.ts`.
 *
 * `null` = pelo menos uma leitura falhou. O envio pode seguir com os padrões
 * nesse caso (`knobsDoCanal`), mas a TELA não pode afirmar um horário que não leu.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerKnobsDoCanal } from "@/lib/automation/janela-do-canal";

import type { JanelaDoNumero } from "./previsao-de-envio";

export async function janelasDosNumeros(
  admin: SupabaseClient,
  organizationId: string,
  /** O principal vem primeiro. */
  numeros: readonly string[],
): Promise<JanelaDoNumero[] | null> {
  const lidos = await Promise.all(numeros.map((id) => lerKnobsDoCanal(admin, organizationId, id)));
  if (lidos.length === 0 || lidos.some((l) => !l.confirmado)) return null;
  return lidos.map(({ knobs }) => ({
    windowStartHour: knobs.windowStartHour,
    windowEndHour: knobs.windowEndHour,
    allowSunday: knobs.allowSunday,
    horarioPorDia: knobs.horarioPorDia,
    timezone: knobs.timezone,
  }));
}
