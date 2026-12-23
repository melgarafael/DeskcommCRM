/**
 * AS FRASES DO "PROCUROU E NÃO ACHOU" (#484, caminho 3).
 *
 * Duas superfícies leem daqui: o AVISO da Central (texto gravado no idioma da
 * organização, porque a Central mostra o que está no banco) e o PAINEL de uso
 * das capacidades (traduzido na hora pelo `t()`).
 *
 * As chaves são a constante `AVISO_DE_BUSCA_VAZIA` e o dicionário é montado a
 * partir dela: a mesma frase não é escrita duas vezes, então não há como o
 * aviso e o painel divergirem na primeira revisão de texto.
 *
 * `{termo}`, `{capacidade}`, `{falhas}` e `{total}` são preenchidos DEPOIS da
 * tradução (lib/i18n/idioma-do-aviso.ts) — o valor é dado do cliente e não pode
 * ser reavaliado como tradução.
 */
export const AVISO_DE_BUSCA_VAZIA = {
  /** Título do aviso da Central — nomeia o termo, porque é ele que pede decisão. */
  titulo: "A busca do agente não achou «{termo}»",
  corpo:
    "O agente procurou «{termo}» em {capacidade} e não encontrou nada. Se o item existe, cadastre-o; se o cliente pediu algo que você não vende, não há o que corrigir.",
  /** O bloco do painel de capacidades: a lista dos termos que não acharam. */
  painelTitulo: "Buscas que não acharam nada",
  painelCorpo:
    "Estes termos foram procurados e não voltaram resultado. Se o item existe no cadastro, cadastre-o; se o cliente pediu algo que você não vende, não há o que corrigir.",
  painelLinha: "{falhas} de {total} buscas sem resultado",
  painelLinhaSingular: "1 de 1 busca sem resultado",
  /** Sem rótulo de catálogo (tool fora do catálogo compilado) — nunca um id cru. */
  capacidadeDesconhecida: "uma capacidade do agente",
} as const;

export const TEXTOS_BUSCA_DE_FERRAMENTAS = {
  [AVISO_DE_BUSCA_VAZIA.titulo]: { es: "La búsqueda del agente no encontró «{termo}»" },
  [AVISO_DE_BUSCA_VAZIA.corpo]: {
    es: "El agente buscó «{termo}» en {capacidade} y no encontró nada. Si el artículo existe, regístralo; si el cliente pidió algo que no vendes, no hay nada que corregir.",
  },
  [AVISO_DE_BUSCA_VAZIA.painelTitulo]: { es: "Búsquedas que no encontraron nada" },
  [AVISO_DE_BUSCA_VAZIA.painelCorpo]: {
    es: "Estos términos se buscaron y no devolvieron resultados. Si el artículo existe en el registro, regístralo; si el cliente pidió algo que no vendes, no hay nada que corregir.",
  },
  [AVISO_DE_BUSCA_VAZIA.painelLinha]: { es: "{falhas} de {total} búsquedas sin resultado" },
  [AVISO_DE_BUSCA_VAZIA.painelLinhaSingular]: { es: "1 de 1 búsqueda sin resultado" },
  [AVISO_DE_BUSCA_VAZIA.capacidadeDesconhecida]: { es: "una capacidad del agente" },
};
