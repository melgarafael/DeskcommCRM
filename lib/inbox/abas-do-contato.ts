/**
 * AS ABAS DO PAINEL DO CONTATO (#5472, itens 7 a 10).
 *
 * O painel nasceu como UMA coluna: catorze blocos empilhados, todos com o mesmo
 * peso, e o dado mais usado por quem vende — a etapa do negócio — lá embaixo,
 * em "Negócios recentes". A coluna media ~3.700 px de rolagem. Este módulo é a
 * declaração única de ONDE cada bloco mora: a aba (Resumo, Negócio, Atividade,
 * Acervo) e a exceção do topo fixo (a carteira). Nenhum componente repete essa
 * lista, e nenhum bloco pode existir fora dela — o `Record` abaixo é fechado no
 * catálogo, então acrescentar módulo sem dizer a aba não compila.
 *
 * ═══ A ORDEM DAS ABAS É CONTÍGUA NO CATÁLOGO, E ISSO É CONTRATO ═══
 *
 * `MODULOS_DA_LATERAL` está na ordem em que a lateral desenha hoje, e o mapa
 * abaixo corta essa ordem em quatro pedaços consecutivos (resumo → negócio →
 * atividade → acervo). Consequência medida: no celular, onde as abas não
 * escondem nada, o painel continua na MESMA ordem de hoje — a casca agrupa, não
 * reordena. Quebrar a contiguidade não muda só o desktop: muda a tela do
 * celular de quem nunca pediu nada.
 *
 * ═══ A CARTEIRA É A ÚNICA FORA DAS ABAS ═══
 *
 * O item 7 da proposta sobe a carteira para o topo fixo, num seletor compacto
 * (é o dado que responde "de quem é este cliente?" antes de qualquer aba). Ela
 * continua sendo um bloco do catálogo — desligá-la em "Personalizar lateral"
 * continua escondendo o bloco —, e `noTopo` é o que diz à casca para desenhá-la
 * acima da barra de abas em vez de dentro de um painel.
 */

import { MODULOS_DA_LATERAL, type IdModuloDaLateral } from "./modulos-da-lateral";

/**
 * As quatro abas, na ordem de leitura. `rotulo` é a CHAVE do dicionário (o
 * texto em português, como em todo o resto do produto) — as quatro já existem
 * em `lib/i18n/dicionario.ts`, com espanhol.
 */
export const ABAS_DO_CONTATO = [
  { id: "resumo", rotulo: "Resumo" },
  { id: "negocio", rotulo: "Negócio" },
  { id: "atividade", rotulo: "Atividade" },
  { id: "acervo", rotulo: "Acervo" },
] as const;

export type AbaDoContato = (typeof ABAS_DO_CONTATO)[number]["id"];

export interface LugarDoBloco {
  aba: AbaDoContato;
  /**
   * `true` só para a carteira: o bloco vive no topo fixo, fora de qualquer aba,
   * e por isso a casca não o desenha dentro de um painel.
   */
  noTopo?: boolean;
}

/**
 * O MAPA — a única fonte de "onde fica cada bloco". Fechado no catálogo: um
 * módulo novo sem aba aqui é erro de compilação, não bloco órfão na tela.
 */
export const LUGAR_DO_BLOCO: Record<IdModuloDaLateral, LugarDoBloco> = {
  contato: { aba: "resumo" },
  anotacoes: { aba: "resumo" },
  // As etiquetas do contato E as da conversa, num bloco só (#5212, item 3):
  // moram na aba Resumo porque é lá que a identidade do cliente já aparece
  // (Contato, Anotações), e a decisão de produto vale para as duas juntas.
  tags: { aba: "resumo" },
  // Item 7 da proposta: a carteira sobe para o topo fixo, no seletor compacto.
  carteira: { aba: "resumo", noTopo: true },

  anuncio: { aba: "negocio" },
  "perfil-enriquecido": { aba: "negocio" },
  demandas: { aba: "negocio" },
  tarefas: { aba: "negocio" },
  followup: { aba: "negocio" },
  memoria: { aba: "negocio" },
  roteiros: { aba: "negocio" },
  // "Negócios recentes" leva junto o bloco de Vendas do negócio ativo, que a
  // proposta lista como bloco próprio da aba Negócio.
  leads: { aba: "negocio" },
  compras: { aba: "negocio" },
  // A estadia do contato (hotelaria, T7): ao lado das compras e dos pedidos.
  hospedagem: { aba: "negocio" },
  pedidos: { aba: "negocio" },

  atividade: { aba: "atividade" },
  acervo: { aba: "acervo" },
};

/** Os blocos de uma aba, na ordem do catálogo — a ordem que a pessoa escolheu. */
export function blocosDaAba(aba: AbaDoContato): IdModuloDaLateral[] {
  return MODULOS_DA_LATERAL.filter((id) => LUGAR_DO_BLOCO[id].aba === aba && !LUGAR_DO_BLOCO[id].noTopo);
}

/** Os blocos do topo fixo (hoje só a carteira). */
export function blocosDoTopo(): IdModuloDaLateral[] {
  return MODULOS_DA_LATERAL.filter((id) => LUGAR_DO_BLOCO[id].noTopo === true);
}

/** A que aba o bloco pertence — inclusive os do topo, que declaram a sua. */
export function abaDoBloco(id: IdModuloDaLateral): AbaDoContato {
  return LUGAR_DO_BLOCO[id].aba;
}

/** Quantos blocos cada aba desenha — a conta que o teste e a revisão usam. */
export function contarBlocosPorAba(): Record<AbaDoContato, number> {
  const conta = { resumo: 0, negocio: 0, atividade: 0, acervo: 0 } as Record<AbaDoContato, number>;
  for (const id of MODULOS_DA_LATERAL) conta[LUGAR_DO_BLOCO[id].aba] += 1;
  return conta;
}
