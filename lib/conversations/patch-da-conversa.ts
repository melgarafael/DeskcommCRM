import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A ÚNICA forma de escrever `conversations.metadata` pela metade (#6122).
 *
 * ─── O defeito que este arquivo existe para impedir ─────────────────────────
 *
 * A coluna é compartilhada (menu, setor, ouvidoria, "IA com o dono", handoff
 * técnico, retomada). Cada módulo fazia o mesmo: lia o objeto, mudava a própria
 * chave e gravava o objeto INTEIRO. Se dois módulos se cruzassem entre a leitura
 * e a escrita, o último apagava a chave do outro — e, no caso medido na issue,
 * o modo "IA com o dono" sumia quando o setor era trocado, logo depois de a rota
 * confirmar que ele estava ligado.
 *
 * O PostgREST não mergeia jsonb num PATCH, então essa escrita precisa de SQL:
 * `fn_conversation_patch` (migration 9715) mergeia SÓ as chaves nomeadas,
 * remove SÓ as nomeadas e leva junto as colunas que andam com a chave, tudo na
 * mesma instrução. Este módulo é a porta de chamada dela — quem grava não monta
 * o jsonb de novo, diz apenas QUAL chave é sua.
 *
 * ─── Como se usa ────────────────────────────────────────────────────────────
 *
 * ```ts
 * await patchDaConversa(db, {
 *   organizationId, conversationId,
 *   gravar: { [CHAVE_DA_ORIGEM_DO_SETOR]: "ia" },
 *   colunas: { sector_id: setorNovo },
 * });
 * ```
 *
 * `colunas` existe porque a marca e a coluna dela não podem andar separadas: o
 * setor grava `sector_id` + `metadata.setor_origem` na MESMA instrução, e o
 * "IA com o dono" grava a chave + `bot_silenced_until`. `exigir` é a condição
 * sobre o que foi lido (compare-and-set): a linha só é tocada se a coluna ainda
 * tiver aquele valor.
 *
 * Quem chama continua dono da REGRA (conversa encerrada, setor manual, contato
 * travado): a função só garante a FORMA da escrita.
 */

/** O nome da função no banco. Um só, para todos os módulos. */
export const FUNCAO_DO_PATCH = "fn_conversation_patch";

export interface PatchDaConversa {
  organizationId: string;
  conversationId: string;
  /** Chaves do `metadata` que ESTE módulo grava. O resto do objeto não é tocado. */
  gravar?: Record<string, unknown>;
  /** Chaves do `metadata` que ESTE módulo remove (desligar apaga, não grava `false`). */
  remover?: readonly string[];
  /**
   * Colunas da conversa que andam junto com a chave, na MESMA instrução.
   * `null` grava NULL (`sector_id` limpo, `bot_silenced_until` liberado).
   */
  colunas?: Record<string, unknown>;
  /**
   * Condição sobre o que foi lido: a escrita só vale se estas colunas ainda
   * tiverem estes valores. É o que mantém a limpeza do setor condicionada ao
   * setor que ela viu.
   */
  exigir?: Record<string, unknown>;
}

/** A linha da conversa DEPOIS da escrita — a mesma forma de um `select *`. */
export type LinhaDaConversa = Record<string, unknown>;

export type ResultadoDoPatch =
  | { ok: true; conversa: LinhaDaConversa }
  /** `nao_casou`: a linha mudou desde a leitura (a condição de `exigir` falhou). */
  | { ok: false; motivo: "nao_casou" }
  /** `falha`: o banco recusou a escrita; `mensagem` é o que ele disse. */
  | { ok: false; motivo: "falha"; mensagem: string };

/**
 * Grava as chaves deste módulo (e as colunas que andam com elas) sem tocar no
 * que os outros gravaram. Nunca lança: devolve o motivo.
 */
export async function patchDaConversa(
  db: SupabaseClient,
  entrada: PatchDaConversa,
): Promise<ResultadoDoPatch> {
  const { data, error } = await db.rpc(FUNCAO_DO_PATCH, {
    p_organization_id: entrada.organizationId,
    p_conversation_id: entrada.conversationId,
    p_metadata_set: entrada.gravar ?? {},
    p_metadata_remove: [...(entrada.remover ?? [])],
    p_columns: entrada.colunas ?? {},
    p_expect: entrada.exigir ?? null,
  });
  if (error) return { ok: false, motivo: "falha", mensagem: error.message };
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, motivo: "nao_casou" };
  return { ok: true, conversa: data as LinhaDaConversa };
}
