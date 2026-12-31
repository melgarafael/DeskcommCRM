/**
 * O REGISTRO de adaptadores de PMS. O vocabulário de
 * `hotelaria_propriedades.adaptador` mora aqui (o CHECK do banco só confere o
 * formato do slug). Adaptador novo: um arquivo nesta pasta, uma linha aqui e um
 * teste que roda `descreverConformidade` — docs/integracao/hotelaria-adaptadores.md.
 */
import type { AdaptadorDePms } from "@/lib/hotelaria/adaptadores/porta";
import { adaptadorUniversal } from "@/lib/hotelaria/adaptadores/universal";

export const ADAPTADORES: Readonly<Record<string, AdaptadorDePms>> = Object.freeze({
  universal: adaptadorUniversal,
});

/** O adaptador gravado na propriedade, ou `null` se o slug não existe mais neste servidor. */
export function adaptadorDe(id: string): AdaptadorDePms | null {
  return Object.hasOwn(ADAPTADORES, id) ? (ADAPTADORES[id] ?? null) : null;
}
