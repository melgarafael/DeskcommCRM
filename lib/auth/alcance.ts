/**
 * ALCANCE DO ADMINISTRADOR POR ÁREA (issue #6239, item 3 da #6103).
 *
 * As áreas são as do catálogo (`NAV_GROUPS`, `lib/navigation/catalogo.ts`).
 * Não entra lista nova: o que o menu já chama de grupo é o vocabulário do
 * recorte. `user_organizations.alcance` guarda a lista; `null` é o
 * administrador completo — o padrão, igual ao de hoje.
 *
 * Decisão ÚNICA de rota: `alcancaArea` é o helper que `requireRole` usa em
 * `lib/auth/require-role.ts`. Lista sem `area` na rota é recusa (falha
 * fechada): as rotas que ainda não declaram a sua área ficam só para o
 * administrador completo até ganharem área na fatia seguinte.
 */
import { NAV_GROUPS, type NavGroupId } from "@/lib/navigation/catalogo";

/** `modulos` é grupo gerado em runtime, nunca um recorte escolhível. */
export type AreaDeAlcance = Exclude<NavGroupId, "modulos">;

/** Os ids de área, derivados do catálogo — a mesma lista do menu. */
export const AREAS_DE_ALCANCE: readonly AreaDeAlcance[] = NAV_GROUPS
  .map((grupo) => grupo.id)
  .filter((id): id is AreaDeAlcance => id !== "modulos");

/**
 * O usuário alcança a área da rota?
 *
 * - `alcance` nulo/ausente = administrador completo: alcança tudo, inclusive
 *   rotas que ainda não declaram área.
 * - lista: só alcança quando a rota declara uma área que está na lista; rota
 *   sem `area` é recusada (falha fechada).
 *
 * Quem chama NÃO é o dono do papel — só o `admin` tem recorte por área; para
 * `agent`/`manager`/`viewer` a decisão continua sendo o rank do `requireRole`.
 */
export function alcancaArea(
  alcance: readonly string[] | null | undefined,
  area: AreaDeAlcance | undefined,
): boolean {
  if (alcance == null) return true;
  if (area === undefined) return false;
  return alcance.includes(area);
}
