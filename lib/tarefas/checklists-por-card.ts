/**
 * OS CHECKLISTS DA ORGANIZAÇÃO, AGRUPADOS POR CARD (#4717, ITEM 3).
 *
 * A aba Tarefas sempre respondeu "o que tenho de fazer". A pergunta do item 3 é
 * outra: "em que ponto está cada atendimento?" — as etapas da cadência, por
 * card, sem abrir card nenhum. O que esta peça faz é AGRUPAR, não recalcular:
 * cada card é montado por `montarChecklistDoNegocio` (`lib/tarefas/checklist.ts`),
 * a MESMA régua do painel do Inbox. Uma segunda conta de progresso aqui faria a
 * aba Tarefas e o card discordarem no primeiro item concluído.
 *
 * ─── O estado é o da TAREFA, não uma cópia ─────────────────────────────────
 *
 * Marcar aqui chama a rota que já existe (`POST /leads/[id]/checklist/[tarefaId]`),
 * que grava `crm_tasks.status` — a mesma linha que a lista e o quadro da aba
 * Tarefas desenham. Não há sincronização a fazer porque não há segunda verdade:
 * o ✔ da lista, o ✔ do card e o ✔ desta visão são o mesmo campo.
 *
 * ─── A ordem é a da OPERAÇÃO ───────────────────────────────────────────────
 *
 * Card cuja cadência rodou por último aparece primeiro: é o atendimento que
 * acabou de receber o plano, e é nele que a equipe está trabalhando. O empate
 * (duas aplicações no mesmo instante) desempata pelo id do negócio para a lista
 * não mudar de ordem entre duas leituras iguais.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { lerPaginadoEmLotes } from "@/lib/supabase/pagina";
import { montarChecklistDoNegocio, type ChecklistDoNegocio } from "@/lib/tarefas/checklist";

/** O `type` da marca que `aplicarPlanoDeTarefas` grava — a origem da lista. */
const TIPO_DA_APLICACAO = "task_plan_applied";
/** O `type` da linha que a conclusão de tarefa grava (autor e data do item). */
const TIPO_DA_CONCLUSAO = "task_completed";
/**
 * O `type` da linha que um item avulso grava (#4717 item 6). Sem ele aqui, o
 * card com avulso aberto mostraria "3 de 3" enquanto o painel do Inbox e a
 * condição de automação contam "3 de 4".
 */
const TIPO_DO_ITEM_AVULSO = "task_checklist_item_added";

/**
 * O teto de aplicações lidas por listagem. Mesmo número da leitura de um card
 * (`LIMITE_DE_APLICACOES`, 200): a lista mostra os cards que a operação tocou, e
 * um teto maior transformaria a visão numa varredura do histórico inteiro.
 */
export const LIMITE_DE_CARDS = 200;

/** Uma aplicação de plano, como a linha `task_plan_applied` a guardou. */
export interface AplicacaoDoCard {
  lead_id: string;
  payload: unknown;
  /** Quando o plano rodou — é o que ordena os cards na visão. */
  created_at: string | Date;
}

/** Uma tarefa, do jeito que a leitura a traz (colunas cruas de `crm_tasks`). */
export interface TarefaDoCard {
  id: string;
  lead_id: string | null;
  title: string;
  status: string;
  due_date: string | Date | null;
}

/** Uma marca de conclusão (`task_completed`) da linha do tempo do negócio. */
export interface MarcaDoCard {
  lead_id: string | null;
  source_id: string | null;
  performed_by_user_id: string | null;
  created_at: string | Date;
}

/** Uma marca de item avulso (`task_checklist_item_added`). */
export interface AvulsoDoCard {
  lead_id: string | null;
  source_id: string | null;
}

export interface CardComChecklist {
  lead_id: string;
  /** O nome do negócio, para o cabeçalho do grupo. Nulo = negócio sem título. */
  negocio_titulo: string | null;
  checklist: ChecklistDoNegocio;
}

export type ResultadoDasListas =
  | { ok: true; cards: CardComChecklist[] }
  | { ok: false; erro: string };

function instante(valor: string | Date): number {
  const ms = valor instanceof Date ? valor.getTime() : Date.parse(valor);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * A REGRA, pura: junta as aplicações de todos os cards, as tarefas e as marcas,
 * e devolve um checklist POR negócio — na ordem da operação (mais recente
 * primeiro).
 *
 * Card cujo checklist ficou vazio (todas as tarefas apagadas na aba Tarefas)
 * NÃO entra na lista: `montarChecklistDoNegocio` devolve `null`, e um grupo sem
 * item seria uma caixa vazia sem nada a marcar.
 */
export function agruparChecklistsPorCard(entrada: {
  aplicacoes: ReadonlyArray<AplicacaoDoCard>;
  tarefas: ReadonlyArray<TarefaDoCard>;
  marcas: ReadonlyArray<MarcaDoCard>;
  /** Na ordem em que foram adicionados (ascendente), como o painel lê. */
  avulsos?: ReadonlyArray<AvulsoDoCard>;
  titulos?: ReadonlyMap<string, string | null>;
}): CardComChecklist[] {
  const aplicacoesPorCard = new Map<string, AplicacaoDoCard[]>();
  const ultimaAplicacao = new Map<string, number>();

  for (const aplicacao of entrada.aplicacoes) {
    if (!aplicacao.lead_id) continue;
    const doCard = aplicacoesPorCard.get(aplicacao.lead_id);
    if (doCard) doCard.push(aplicacao);
    else aplicacoesPorCard.set(aplicacao.lead_id, [aplicacao]);

    const quando = instante(aplicacao.created_at);
    if (quando > (ultimaAplicacao.get(aplicacao.lead_id) ?? 0)) {
      ultimaAplicacao.set(aplicacao.lead_id, quando);
    }
  }

  const cards: CardComChecklist[] = [];
  for (const [leadId, aplicacoes] of aplicacoesPorCard) {
    // `montarChecklistDoNegocio` ignora tarefa/marca de outro negócio por
    // `tarefaPorId`, mas a linha da marca é filtrada aqui: o mesmo `source_id`
    // não existe em dois negócios, e passar a lista inteira só aumentaria o
    // mapa à toa. O recorte é do CARD, nunca da organização.
    const checklist = montarChecklistDoNegocio({
      negocioId: leadId,
      aplicacoes,
      tarefas: entrada.tarefas.filter((tarefa) => tarefa.lead_id === leadId),
      marcas: entrada.marcas.filter((marca) => marca.lead_id === leadId),
      avulsos: (entrada.avulsos ?? []).filter((avulso) => avulso.lead_id === leadId),
    });
    if (!checklist) continue;
    cards.push({
      lead_id: leadId,
      negocio_titulo: entrada.titulos?.get(leadId) ?? null,
      checklist,
    });
  }

  return cards.sort(
    (a, b) =>
      (ultimaAplicacao.get(b.lead_id) ?? 0) - (ultimaAplicacao.get(a.lead_id) ?? 0) ||
      a.lead_id.localeCompare(b.lead_id),
  );
}

/**
 * Lê a organização e devolve os checklists por card.
 *
 * A leitura vai pelo client da SESSÃO (RLS), como a lista de tarefas: quem não
 * vê um negócio não vê o checklist dele. `organization_id` vai à mão mesmo
 * assim — é a regra do repo, e não é redundante quando o client for
 * service-role (o mesmo módulo serve aos dois caminhos).
 *
 * Falha de leitura é `{ ok: false }`, nunca lista vazia: "não consegui ler" e
 * "nenhuma cadência aplicada" são respostas diferentes, e a tela precisa poder
 * dizer qual das duas aconteceu.
 */
export async function lerChecklistsPorCard(
  sessao: SupabaseClient,
  organizationId: string,
): Promise<ResultadoDasListas> {
  const { data: aplicacoes, error: erroDasAplicacoes } = await sessao
    .from("crm_lead_activities")
    .select("lead_id, payload, created_at")
    .eq("organization_id", organizationId)
    .eq("type", TIPO_DA_APLICACAO)
    // As 200 MAIS RECENTES (desc), devolvidas à ordem ascendente: dentro do
    // card, a ordem dos planos é a da aplicação. Com `asc + limit`, uma
    // organização com mais de 200 aplicações veria só os cards mais antigos.
    .order("created_at", { ascending: false })
    .limit(LIMITE_DE_CARDS);
  if (erroDasAplicacoes) return { ok: false, erro: erroDasAplicacoes.message };

  const linhas = ((aplicacoes ?? []) as AplicacaoDoCard[]).reverse().filter(
    (linha) => typeof linha.lead_id === "string" && linha.lead_id.length > 0,
  );
  if (linhas.length === 0) return { ok: true, cards: [] };

  const leadIds = [...new Set(linhas.map((linha) => linha.lead_id))];

  const [tarefas, marcas, avulsos, negocios] = await Promise.all([
    // The 200-application limit does not bound the number of rows per card.
    // A missing task would look like a deleted step, inflating progress.
    lerPaginadoEmLotes<TarefaDoCard>(leadIds, (lote, inicio, fim, contar) =>
      sessao
        .from("crm_tasks")
        .select("id, lead_id, title, status, due_date", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .in("lead_id", lote)
        .order("id")
        .range(inicio, fim),
    ),
    lerPaginadoEmLotes<MarcaDoCard>(leadIds, (lote, inicio, fim, contar) =>
      sessao
        .from("crm_lead_activities")
        .select("lead_id, source_id, performed_by_user_id, created_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .eq("type", TIPO_DA_CONCLUSAO)
        .in("lead_id", lote)
        .order("created_at")
        .order("id")
        .range(inicio, fim),
    ),
    lerPaginadoEmLotes<AvulsoDoCard>(leadIds, (lote, inicio, fim, contar) =>
      sessao
        .from("crm_lead_activities")
        .select("lead_id, source_id, created_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", organizationId)
        .eq("type", TIPO_DO_ITEM_AVULSO)
        .in("lead_id", lote)
        .order("created_at")
        .order("id")
        .range(inicio, fim),
    ),
    sessao.from("crm_leads").select("id, title").eq("organization_id", organizationId).in("id", leadIds),
  ]);

  const erro = tarefas.erro ?? marcas.erro ?? avulsos.erro ?? negocios.error?.message;
  if (erro || tarefas.truncado || marcas.truncado || avulsos.truncado) {
    const motivo = erro ?? "checklist_incompleto";
    logger.warn("[checklist.por-card] leitura das listas falhou", {
      organization_id: organizationId,
      error: motivo,
    });
    return { ok: false, erro: motivo };
  }

  const titulos = new Map<string, string | null>();
  for (const negocio of (negocios.data ?? []) as Array<{ id: string; title: string | null }>) {
    titulos.set(negocio.id, negocio.title);
  }

  return {
    ok: true,
    cards: agruparChecklistsPorCard({
      aplicacoes: linhas,
      tarefas: tarefas.linhas,
      marcas: marcas.linhas,
      avulsos: avulsos.linhas,
      titulos,
    }),
  };
}
