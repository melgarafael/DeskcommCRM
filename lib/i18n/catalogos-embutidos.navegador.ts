/**
 * O par de `catalogos-embutidos.ts` para o navegador: nenhum catálogo embutido.
 * Quem escolhe entre os dois é `#catalogos-embutidos`, no `package.json`.
 */
import type { Idioma } from "./idiomas";

export const CATALOGOS_EMBUTIDOS: Partial<Record<Idioma, Readonly<Record<string, string>>>> = {};
