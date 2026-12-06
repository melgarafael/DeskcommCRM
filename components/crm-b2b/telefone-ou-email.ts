import { type CodigoDoPais, normalizePhone } from "@/lib/channels/phone-variants";

/**
 * O que foi digitado vira telefone (E.164) ou e-mail; nenhum dos dois, `null`.
 * Número sem DDI é lido no `pais` (padrão do telefone da organização; sem ele, Brasil).
 */
export function telefoneOuEmail(
  texto: string,
  pais?: CodigoDoPais,
): { phone_number: string } | { email: string } | null {
  const limpo = texto.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpo)) return { email: limpo.toLowerCase() };
  const telefone = normalizePhone(limpo, pais);
  return telefone ? { phone_number: telefone } : null;
}
