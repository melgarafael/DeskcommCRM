/**
 * O FATO "O CHECKLIST DESTE CARD ESTÁ CONCLUÍDO?" (#4717, ITEM 5).
 *
 * A condição de automação `lead.checklist_concluido` pergunta ao BANCO, não ao
 * evento: o payload de um `lead.updated` não sabe quantos itens da cadência
 * faltam marcar. É o mesmo desenho das condições do contato (#3814, ver
 * `fatos-do-contato.ts`): o motor lê o fato UMA vez por avaliação e entrega
 * pronto ao avaliador, que continua síncrono — uma consulta por regra (ou por
 * condição) seria o N+1 que a condição existe para evitar.
 *
 * ─── A RÉGUA É A DO PAINEL, NÃO UMA NOVA ───────────────────────────────────
 *
 * `lerChecklistDoNegocio` (`lib/tarefas/checklist.ts`) é quem monta a lista: a
 * ordem vem de `payload.tarefa_ids`, o estado de `crm_tasks.status` e o autor da
 * linha `task_completed`. Contar aqui "quantas tarefas do negócio estão done"
 * seria a segunda régua que a issue proíbe — e a condição passaria a disparar
 * para um card cujo painel diz "1 de 7".
 *
 * ─── "NÃO MEDIDO" NÃO É "NÃO CONCLUÍDO" ────────────────────────────────────
 *
 * Falha de leitura deixa `checklist: null`, e o avaliador responde FALSO nos
 * dois sentidos (`sim` e `nao`). Inventar `false` faria a regra "quando o
 * checklist NÃO estiver concluído, crie a tarefa de cobrança" disparar para todo
 * card cuja leitura falhou — a loteria que estas condições vieram substituir.
 */
import type { Db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { lerChecklistDoNegocio } from "@/lib/tarefas/checklist";

/** O resumo que a condição lê. `total` nunca é 0 quando o checklist existe. */
export type ResumoDoChecklist = { concluidos: number; total: number };

export type FatosDoChecklist = {
  /** O instante da leitura (ISO) — mesma forma dos fatos do contato. */
  agora: string;
  /** `null` = não medido. `{concluidos:0,total:3}` = medido e nada marcado. */
  checklist: ResumoDoChecklist | null;
};

/**
 * Lê o checklist do negócio e devolve só o RESUMO.
 *
 * `lerChecklistDoNegocio` devolve `null` para "nenhum plano aplicado" — e aqui
 * isso continua sendo "não há checklist", não "checklist vazio": a condição
 * trata os dois como falso, e o comentário em `conditions.ts` declara por quê.
 */
export async function carregarFatosDoChecklist(
  db: Db,
  pedido: { organizationId: string; leadId: string; agora?: Date },
): Promise<FatosDoChecklist> {
  const agora = (pedido.agora ?? new Date()).toISOString();

  try {
    const resultado = await lerChecklistDoNegocio(db, {
      organizationId: pedido.organizationId,
      leadId: pedido.leadId,
    });
    if (!resultado.ok) {
      logger.warn("[automation.fatos] não foi possível ler o checklist do negócio", {
        organization_id: pedido.organizationId,
        lead_id: pedido.leadId,
        error: resultado.erro,
      });
      return { agora, checklist: null };
    }
    const checklist = resultado.checklist;
    if (!checklist) return { agora, checklist: null };
    return { agora, checklist: { concluidos: checklist.concluidos, total: checklist.total } };
  } catch (err) {
    logger.warn("[automation.fatos] leitura do checklist lançou", {
      organization_id: pedido.organizationId,
      lead_id: pedido.leadId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { agora, checklist: null };
  }
}
