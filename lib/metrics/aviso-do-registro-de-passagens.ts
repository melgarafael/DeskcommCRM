/**
 * A frase que diz desde quando a conta de passagens para pessoa vale.
 *
 * `registroDesde` vem de `fn_passagens_registro_desde`: nulo quando não há o que avisar,
 * o fim do período quando ele é todo anterior ao registro. Ausente é banco ainda não
 * atualizado: sem aviso.
 */
export function avisoDoRegistroDePassagens(
  registroDesde: string | null | undefined,
  fim: string,
  formatarData: (iso: string) => string,
  t: (texto: string) => string,
): string | null {
  if (!registroDesde) return null;
  if (Date.parse(registroDesde) >= Date.parse(fim)) return t("Neste período este registro ainda não existia.");
  return t("Contado desde {data}. Antes disso, este registro não existia.").replace(
    "{data}",
    formatarData(registroDesde),
  );
}
