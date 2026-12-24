const NAO_EXISTIA = "Neste período, as passagens para uma pessoa ainda não eram registradas.";

/**
 * A frase que diz desde quando a conta de passagens para pessoa vale, para a tela que mostra o TOTAL.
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
  if (Date.parse(registroDesde) >= Date.parse(fim)) return t(NAO_EXISTIA);
  return t("Contado desde {data}. Antes disso, as passagens para uma pessoa não eram registradas.").replace(
    "{data}",
    formatarData(registroDesde),
  );
}

/**
 * A TAXA divide as passagens pelas mensagens do período. Com o registro começando no meio
 * dele, o numerador cobre só uma parte e a taxa sai menor do que foi: melhor não mostrar.
 *
 * O dia em que o registro começou conta como coberto, senão o aviso mandaria escolher um
 * período que também não mostraria a taxa. Dias em UTC, como nas telas de Uso e Evolução.
 */
export function taxaDePassagensVale(registroDesde: string | null | undefined, primeiroDia: string): boolean {
  return !registroDesde || new Date(registroDesde).toISOString().slice(0, 10) <= primeiroDia;
}

/**
 * O que aparece embaixo da taxa, ou do traço quando ela não vale. `from` e `to` são dias UTC.
 * Registro que começou durante o primeiro dia: a taxa aparece, com o "Contado desde".
 */
export function avisoDaTaxaDePassagens(
  registroDesde: string | null | undefined,
  { from, to }: { from: string; to: string },
  formatarData: (iso: string) => string,
  t: (texto: string) => string,
): string | null {
  if (!registroDesde || Date.parse(registroDesde) <= Date.parse(`${from}T00:00:00Z`)) return null;
  const fim = `${to}T23:59:59.999Z`;
  if (taxaDePassagensVale(registroDesde, from) || Date.parse(registroDesde) >= Date.parse(fim)) {
    return avisoDoRegistroDePassagens(registroDesde, fim, formatarData, t);
  }
  return t(
    "A contagem de passagens para uma pessoa começou em {data}. Para ver a taxa, escolha um período a partir dessa data.",
  ).replace("{data}", formatarData(registroDesde));
}
