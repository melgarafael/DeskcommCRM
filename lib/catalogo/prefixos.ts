/**
 * Prefixo de `id_externo` reservado aos produtos que vêm do conector Bling
 * (#5217). `catalog_products.id_externo` é compartilhado entre o feed e o ERP;
 * o prefixo mantém as duas identidades separadas e deixa cada rodada enxergar
 * só os produtos da sua origem: o feed não desativa o que é do Bling, e o
 * Bling não desativa o que é do feed.
 */
export const PREFIXO_DO_ID_EXTERNO_DO_BLING = "bling:";
