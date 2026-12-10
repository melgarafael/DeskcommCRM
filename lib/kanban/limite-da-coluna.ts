/**
 * Quantos cards uma coluna do quadro desenha (#4788, #4321).
 *
 * Toda coluna desenha por partes ("Mostrar mais"): GANHO e PERDA de 50 em 50, as
 * ABERTAS de 100 em 100. As abertas desenhavam todos; num funil com mil negócios
 * numa etapa só, eram mil cards na tela, e cada clique que redesenha o quadro
 * (marcar um card) travava o navegador. Uma etapa com até 100 negócios continua
 * inteira, sem botão. O contador, os totais, a busca e "selecionar a etapa"
 * continuam contando a coluna inteira: o corte é só do que é desenhado.
 *
 * O corte é sempre um PREFIXO da lista da coluna (a ordem do quadro,
 * `compararNaEtapa`). É isso que mantém o arraste certo: o índice que o dnd
 * devolve na parte mostrada é o mesmo índice na lista inteira, e o vizinho de
 * baixo de quem cai no fim da parte mostrada é o primeiro escondido
 * (`KanbanBoard.handleDragEnd` lê a etapa inteira).
 *
 * Dois cards entram mesmo além do corte:
 *  - o que acabou de ser SOLTO pelo arraste: soltar logo abaixo do último
 *    mostrado grava a posição entre ele e o primeiro escondido, e o card vira o
 *    seguinte — sem isto ele sumia da tela na hora;
 *  - o do dossiê aberto (o deep link `?lead=` abre o dossiê de um negócio que
 *    pode estar além do corte).
 * O limite sobe até eles e FICA (estado da coluna): fechar o dossiê não faz o
 * card sumir de baixo do cursor.
 */
export const CARDS_POR_VEZ = 50;
export const CARDS_POR_VEZ_NA_ABERTA = 100;

/** De quantos em quantos a coluna desenha — o primeiro corte e cada "Mostrar mais". */
export function passoDaColuna(etapa: {
  is_won?: boolean | null;
  is_lost?: boolean | null;
}): number {
  return etapa.is_won || etapa.is_lost ? CARDS_POR_VEZ : CARDS_POR_VEZ_NA_ABERTA;
}

/** O limite que inclui os cards que têm de aparecer. Nunca diminui. */
export function limiteQueMostra<T extends { id: string }>(
  cards: readonly T[],
  { limite, fixos }: { limite: number; fixos: ReadonlyArray<string | null | undefined> },
): number {
  let n = limite;
  for (const id of fixos) {
    if (!id) continue;
    const pos = cards.findIndex((c) => c.id === id);
    if (pos + 1 > n) n = pos + 1;
  }
  return n;
}

export function cardsVisiveisDaColuna<T extends { id: string }>(cards: T[], limite: number): T[] {
  if (cards.length <= limite) return cards;
  return cards.slice(0, limite);
}
