/**
 * A HIERARQUIA DAS TRÊS COLUNAS DO INBOX (#5472).
 *
 * No computador a lista, a conversa e o painel do contato nasciam como três
 * `<div>` iguais: mesmo fundo, mesmo peso, mesma densidade. Quem abre a Inbox
 * não tem para onde olhar — e o defeito não é de largura (o arraste do #2579 já
 * resolve isso), é de PESO declarado. Este módulo é a declaração única desse
 * peso: a ORDEM em que as colunas aparecem, o PAPEL de cada uma e a densidade
 * que o componente aplica. O layout só lê daqui; nenhum arquivo repete a lista.
 *
 * Os três papéis, e o que cada um promete:
 *
 *   • `densa` (lista) — varredura rápida. Fundo rebaixado, cartões compactos;
 *     ela é o índice, não o conteúdo.
 *   • `dominante` (conversa) — o palco. Fundo da superfície, a maior trilha da
 *     grade (`gradeDoDesktop`); é onde o atendente passa o dia.
 *   • `secundaria` (painel do contato) — consulta, não leitura contínua. Fundo
 *     rebaixado como a lista e o mesmo tom, um degrau mais leve.
 *
 * `minmax(0,1fr)` na conversa não é detalhe: sem o `0` a trilha tem piso
 * `auto` e um cabeçalho teimoso empurra a ficha para fora da tela (medido no
 * #2579, comentário da linha do grid em `InboxLayout.tsx`).
 */

import type { Faixa, LargurasDoInbox } from "./larguras-do-inbox";

export type IdDaColuna = "lista" | "conversa" | "ficha";

/**
 * Peso visual. É o atributo `data-papel` do DOM — teste e depuração leem o
 * papel declarado, não a cor computada.
 */
export type PapelDaColuna = "densa" | "dominante" | "secundaria";

export interface ColunaDeclarada {
  id: IdDaColuna;
  /** 1 = primeira da esquerda. Ordem de leitura, não `order` de CSS. */
  ordem: 1 | 2 | 3;
  papel: PapelDaColuna;
  /**
   * A coluna só existe como coluna a partir do `xl` (abaixo é Sheet). A ordem
   * continua declarada para o painel que sobe em gaveta.
   */
  somenteDesktop: boolean;
}

export const COLUNAS_DA_INBOX: readonly ColunaDeclarada[] = [
  { id: "lista", ordem: 1, papel: "densa", somenteDesktop: false },
  { id: "conversa", ordem: 2, papel: "dominante", somenteDesktop: false },
  { id: "ficha", ordem: 3, papel: "secundaria", somenteDesktop: true },
] as const;

/**
 * Classes do peso visual. Ficam AQUI, e não no JSX, porque o teste mede a
 * declaração; e porque o painel do contato também é montado na gaveta do
 * celular, que precisa do mesmo tom.
 *
 * A lista usa dois degraus de `surface-elevated` e a ficha um, sobre o
 * `background` da conversa. São três planos distintos nos dois temas, mas o
 * sentido muda: no claro (`#f5f3ee` sobre `#faf9f6`) a conversa é o plano mais
 * CLARO; no escuro (`#272620` sobre `#161510`) as laterais sobem e a conversa é
 * o plano mais FUNDO. Medido pela tela em 04/12 (#5497): claro 247/250/248,
 * escuro 31/31/25 · 27/25/21 · 22/21/16 (lista · ficha · conversa, em sRGB).
 * Inverter o escuro exigiria trocar também o `bg-background` do cabeçalho, do
 * compositor e do painel, que cobrem a coluna.
 */
const CLASSE_DO_PAPEL: Record<PapelDaColuna, string> = {
  densa: "bg-surface-elevated/60",
  dominante: "bg-background",
  secundaria: "bg-surface-elevated/30",
};

export function classeDoPapel(papel: PapelDaColuna): string {
  return CLASSE_DO_PAPEL[papel];
}

export function colunaDeclarada(id: IdDaColuna): ColunaDeclarada {
  const achada = COLUNAS_DA_INBOX.find((c) => c.id === id);
  // `throw` e não fallback silencioso: id fora da lista é erro de programação,
  // e uma coluna sem papel voltaria a ter "o mesmo peso" que a issue reclama.
  if (!achada) throw new Error(`coluna desconhecida na hierarquia da Inbox: ${id}`);
  return achada;
}

/**
 * O `grid-template-columns` do desktop, para o estilo inline do arraste.
 *
 * Antes a conversa era `minmax(0,1fr)` montado à mão em `InboxLayout`; agora a
 * regra mora aqui ao lado dos papéis, e o layout só decide as medidas. O
 * recolhimento do painel (#3004) troca a trilha da ficha pelo trilho de 44px
 * (`LARGURA_DO_TRILHO_DO_PAINEL`, 2.75rem) sem mexer na largura guardada.
 */
export const LARGURA_DO_TRILHO_DO_PAINEL = "2.75rem";

export function gradeDoDesktop(
  medidas: Pick<LargurasDoInbox, "lista" | "ficha">,
  opcoes: { temFicha?: boolean; painelRecolhido?: boolean } = {},
): string {
  const { temFicha = true, painelRecolhido = false } = opcoes;
  // Abaixo do `xl` a ficha é Sheet e a grade tem duas trilhas: repetir a
  // terceira criaria uma coluna fantasma de 0px.
  if (!temFicha) return `${medidas.lista}px minmax(0,1fr)`;
  const ficha = painelRecolhido ? LARGURA_DO_TRILHO_DO_PAINEL : `${medidas.ficha}px`;
  return `${medidas.lista}px minmax(0,1fr) ${ficha}`;
}

/**
 * Quanto da grade a conversa ocupa, em fração — a medida que o teste usa para
 * prender "conversa dominante" sem foto de pixel.
 *
 * O piso é 1,4× a MAIOR coluna lateral: em `xl` (992px de grade, já sem a
 * navegação e o `sm:p-6` do <main>) dá 424px de conversa contra 296px de ficha
 * (1,43×), e em `2xl` (1248px) 628 contra 320 (1,96×).
 * Abaixo do `xl` a ficha nem é coluna (é Sheet), então a regra não se aplica:
 * duas colunas com a conversa em `1fr` já são hierarquia.
 */
export function fracaoDaConversa(
  faixa: Pick<Faixa, "lista" | "ficha">,
  larguraDaGrade: number,
): number | null {
  if (!Number.isFinite(larguraDaGrade) || larguraDaGrade <= 0) return null;
  const conversa = larguraDaGrade - faixa.lista - faixa.ficha;
  if (conversa <= 0) return null;
  return conversa / larguraDaGrade;
}
