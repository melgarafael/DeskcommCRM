/**
 * O cabeçalho do SEGREDO que o webhook da hotelaria aceita de quem não sabe
 * assinar (PMS como a Cloudbeds, Zapier, Make, n8n).
 *
 * Mora sozinho, sem `node:crypto`, para a tela da aba Conexão importá-lo: o
 * literal é contrato de fio (configurado uma vez no sistema do hotel; renomear
 * faz toda entrega voltar 401) e não se repete em mais nenhum arquivo — a
 * entrada, o teste e a tela importam ESTA constante.
 */
export const HEADER_SEGREDO_DA_HOTELARIA = "x-deskcomm-segredo";

/** Troca o marcador `{cabecalho}` de uma frase da tela pelo nome do cabeçalho. */
export function comOCabecalho(frase: string): string {
  return frase.replace("{cabecalho}", HEADER_SEGREDO_DA_HOTELARIA);
}
