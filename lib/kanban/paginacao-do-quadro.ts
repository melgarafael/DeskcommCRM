/**
 * A JANELA DO QUADRO (#4321, passo 2).
 *
 * ─── Por que existe ────────────────────────────────────────────────────────
 *
 * O passo 1 (#5628) tirou o corte CALADO: colunas explícitas, `organization_id`
 * no filtro, leitura por páginas com `.range()` e `truncado` quando o fim não
 * podia ser provado. O custo continuou: o quadro lê o funil INTEIRO em toda
 * abertura — e cada linha lida passa por `fn_can_view_lead`, que não é inlinada.
 * Num funil de milhares de negócios o custo cresce com a HISTÓRIA do funil, não
 * com o que cabe na tela.
 *
 * Esta janela é o passo 2 pela ponta que não muda contrato: quem manda
 * `?limite=` recebe um PEDAÇO e pagina com `?cursor=`, e quem não manda recebe
 * exatamente o que recebia antes. A tela só troca quando tiver "carregar mais"
 * por coluna contra o servidor — a fatia seguinte, que também precisa do total
 * por etapa calculado no banco (RPC `security invoker`).
 *
 * ─── A ORDEM, que é o contrato ─────────────────────────────────────────────
 *
 * `(position_in_stage, id)`, a MESMA que o quadro já ordena. A janela não
 * inventa ordem: se inventasse, o cursor seguinte cairia no meio de um grupo de
 * posições empatadas e um card sumiria entre páginas. `id` é o desempate
 * estável — dois cards na mesma posição saem sempre na mesma ordem, e a página
 * seguinte começa DEPOIS do último devolvido, não "mais ou menos ali".
 *
 * ─── O CURSOR, e por que não é offset ──────────────────────────────────────
 *
 * Offset (`?pagina=2`) desloca a página inteira quando OUTRO card entra ou sai
 * antes da fronteira; keyset compara a CHAVE (`position_in_stage`, depois `id`)
 * e não desloca. Mas a chave é mutável: um card que o arraste move para DEPOIS
 * do cursor volta numa página seguinte, e um que vai para ANTES dele não
 * aparece nesta paginação (medido na triagem do #5855: `[a,e,b,c,f,d,h,a]` —
 * `a` duas vezes, `g` nunca; trancado no caso (f) de `route-janela.test.ts`).
 * Quem consome a janela reconcilia por `id` e recebe os movimentos pelo
 * realtime.
 */
import { z } from "zod";

/** A ordem declarada do quadro. O cursor e a consulta leem daqui. */
export const ORDEM_DO_QUADRO = ["position_in_stage", "id"] as const;

export const LIMITE_MINIMO = 1;
/**
 * Teto do pedaço. Abaixo do `max_rows` do PostgREST (1.000,
 * `supabase/config.toml`): uma janela acima disso chegaria CORTADA — e cortada
 * calada, que é o defeito que o passo 1 fechou. 500 é o que uma coluna desenha
 * de uma vez com folga (a tela desenha de 100 em 100).
 */
export const LIMITE_MAXIMO = 500;

/**
 * O `id` do cursor entra numa GRAMÁTICA (`position_in_stage.gt.X,and(...)`):
 * sem validar, um `id` com vírgula ou parêntese reescreveria o filtro. O formato
 * cobre uuid e os ids de fixture; qualquer outra coisa é cursor inválido.
 */
const ID_NO_CURSOR = /^[0-9A-Za-z_-]{1,64}$/;

const cursorSchema = z.object({
  position_in_stage: z.number().finite(),
  id: z.string().regex(ID_NO_CURSOR),
});

export type CursorDoQuadro = z.infer<typeof cursorSchema>;

/**
 * Os parâmetros aceitos. `limite` é o que LIGA a janela: sem ele a rota segue
 * no caminho de sempre, e nenhum outro parâmetro muda de significado.
 */
export const janelaDoQuadroSchema = z.object({
  limite: z.coerce.number().int().min(LIMITE_MINIMO).max(LIMITE_MAXIMO).optional(),
  cursor: z.string().max(600).optional(),
});

export function codificarCursorDoQuadro(cursor: CursorDoQuadro): string {
  return Buffer.from(
    JSON.stringify({ position_in_stage: cursor.position_in_stage, id: cursor.id }),
    "utf8",
  ).toString("base64url");
}

export function lerCursorDoQuadro(bruto: string): CursorDoQuadro | null {
  try {
    const parsed = cursorSchema.safeParse(
      JSON.parse(Buffer.from(bruto, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * O número como o PostgREST espera no filtro: `numeric` sem notação científica
 * e sem separador de milhar. `String()` de um número finito é exatamente isso
 * (o `1e-7` do `String` não aparece: a posição nasce em múltiplos de 1000 e os
 * meios são metades simples).
 */
export function numeroDaPosicao(posicao: number): string {
  return Number.isFinite(posicao) ? String(posicao) : "0";
}

/**
 * O filtro do keyset: o que vem DEPOIS da chave do último card devolvido.
 *
 * `position_in_stage > p` OU (`position_in_stage = p` E `id > i`) — a mesma
 * árvore booleana que `lib/leads/timeline-query.ts` usa para o dossiê. A
 * comparação de `id` é a de texto do Postgres, igual à do `.order("id")`.
 */
export function filtroDepoisDoCursor(cursor: CursorDoQuadro): string {
  const posicao = numeroDaPosicao(cursor.position_in_stage);
  return `position_in_stage.gt.${posicao},and(position_in_stage.eq.${posicao},id.gt.${cursor.id})`;
}

/** A chave de paginação de uma linha lida — `null` quando não dá para paginar. */
export function cursorDaLinha(linha: {
  id: string;
  position_in_stage: number | string;
}): CursorDoQuadro | null {
  const posicao = Number(linha.position_in_stage);
  if (!Number.isFinite(posicao)) return null;
  if (!ID_NO_CURSOR.test(linha.id)) return null;
  return { position_in_stage: posicao, id: linha.id };
}

type PaginaDe<T> = (
  inicio: number,
  fim: number,
  contar: boolean,
) => PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
  count: number | null;
}>;

/**
 * A leitura da janela: UMA consulta de `limite + 1` linhas.
 *
 * O `+ 1` é como se sabe que há mais sem contar o funil: a linha extra não vai
 * para a resposta, só responde "tem próxima página". É o mesmo desenho de
 * `lib/cadencias/paginacao.ts`. Não usa `lerPaginado` de propósito — aquele laço
 * existe para ler TUDO com o fim provado, que é justamente o custo que a janela
 * tira do caminho.
 *
 * `truncado` é sempre `false`: a janela não promete o funil inteiro, então não
 * há fim a provar — o "acabou" é o `has_more: false`.
 */
export async function lerJanela<T extends { id: string; position_in_stage: number | string }>(
  pagina: PaginaDe<T>,
  limite: number,
): Promise<{
  linhas: T[];
  temMais: boolean;
  cursor: string | null;
  truncado: boolean;
  erro: string | null;
}> {
  const { data, error } = await pagina(0, limite, false);
  if (error) {
    return { linhas: [], temMais: false, cursor: null, truncado: false, erro: error.message };
  }

  const lidas = data ?? [];
  const temMais = lidas.length > limite;
  const linhas = temMais ? lidas.slice(0, limite) : lidas;
  const ultima = linhas[linhas.length - 1];
  const chave = ultima ? cursorDaLinha(ultima) : null;

  return {
    linhas,
    temMais,
    cursor: temMais && chave ? codificarCursorDoQuadro(chave) : null,
    truncado: false,
    erro: null,
  };
}
