/**
 * Ação `create_task` — o lembrete interno da automação (#1540).
 *
 * Grava `crm_tasks`, audita e avisa o responsável pelo MESMO caminho do
 * `push.handler` (`enviarPushAoUsuario`) — só que dirigido ao dono da tarefa e
 * não ao canal. Nada aqui chega ao cliente: o título é lido por uma pessoa na
 * tela de tarefas.
 *
 * Toda a regra (placeholders, prazo, atribuição, audit, push) mora em
 * `lib/tarefas/criar-tarefa.ts`, que esta ação e o nó `internal_task` dos
 * fluxos compartilham — dois executores da mesma operação escritos à mão
 * divergiriam no primeiro ajuste, e a divergência aqui é invisível: os dois
 * "criam tarefa", só que um esquece o audit.
 */
import { uuidV5 } from "../uuid-v5";
import { registerAction } from "@/lib/automation/actions";
import { portaDaAplicacao } from "@/lib/db";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { criarTarefaInterna, type AtribuicaoDaTarefa } from "@/lib/tarefas/criar-tarefa";

// A fila pode repetir um evento depois do INSERT e antes do recibo de consumo.
// Cada posição da regra é independente, mesmo entre duas tarefas iguais.
const namespaceTarefa = "6fbb30e2-8a1a-4e86-9a9d-818280f7808a";

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  const titulo = typeof config.titulo === "string" ? config.titulo : "";
  const venceEmDias = typeof config.vence_em_dias === "number" ? config.vence_em_dias : null;
  const prioridade = typeof config.prioridade === "string" ? config.prioridade : null;
  const lead = ctx.context.lead as { id: string } | undefined;
  const contact = ctx.context.contact as { id: string; carteira_user_id?: string | null } | undefined;

  // A32: "dono da carteira" = o dono do CONTATO (`carteira_user_id`), que vem na linha do contato do
  // contexto (já filtrada pela organização). Vira um responsável fixo antes de gravar, então
  // `criarTarefaInterna` não sabe que a opção existe. Contato sem dono: recusa por `sem_dono`,
  // a mesma resposta de "dono do negócio" sem negócio — nunca inventa um responsável.
  const atribuirA =
    config.atribuir_a === "dono_da_carteira"
      ? typeof contact?.carteira_user_id === "string" && contact.carteira_user_id
        ? { usuario_id: contact.carteira_user_id }
        : null
      : atribuicao(config.atribuir_a);

  // Opção POR REGRA (#5357), desligada por padrão: só o `true` explícito liga.
  // Qualquer outro valor (ausente, `"true"` string, lixo de importação) mantém o
  // comportamento antigo — criar a tarefa, mesmo que já exista uma pendente.
  const anexarAPendente = config.anexar_a_pendente === true;

  if (config.atribuir_a === "dono_da_carteira" && !atribuirA && titulo && prioridade && venceEmDias !== null) {
    return { type: "create_task", status: "skipped", detail: { reason: "sem_dono" } };
  }
  if (!titulo || venceEmDias === null || !atribuirA || !prioridade) {
    return { type: "create_task", status: "skipped", detail: { reason: "missing_input" } };
  }
  if (!lead && !contact) {
    return { type: "create_task", status: "skipped", detail: { reason: "no_target" } };
  }

  const resultado = await criarTarefaInterna(portaDaAplicacao(), {
    organizationId: ctx.organizationId,
    titulo,
    venceEmDias,
    atribuirA,
    prioridade: prioridade as "low" | "medium" | "high" | "urgent",
    leadId: lead?.id ?? null,
    contactId: contact?.id ?? null,
    descricao: `Regra: ${ctx.ruleName}`,
    origem: `automation:${ctx.ruleId}`,
    anexarAoTarefaPendente: anexarAPendente,
    ...(!anexarAPendente && ctx.actionIndex !== undefined && {
      idDaAcao: uuidV5(
        JSON.stringify([ctx.organizationId, ctx.event.id, ctx.ruleId, ctx.actionIndex]),
        namespaceTarefa,
      ),
    }),
    requestId: ctx.requestId,
  });

  if (!resultado.ok) {
    // `sem_dono`/`titulo_vazio` são recusa de CONFIGURAÇÃO e não falha de
    // infra: dizer "failed" com mensagem de rede ensinaria o operador a
    // reenviar uma regra que nunca vai funcionar como está. Já `falha` é o
    // INSERT que não entrou: isso é infra, e "skipped" esconderia o erro.
    if (resultado.codigo === "falha") {
      return { type: "create_task", status: "failed", error: resultado.erro ?? "falha" };
    }
    return {
      type: "create_task",
      status: "skipped",
      detail: { reason: resultado.codigo },
    };
  }

  return {
    type: "create_task",
    status: "success",
    detail: {
      task_id: resultado.tarefa_id,
      ...(resultado.recuperada && { recuperada: true }),
      assigned_to: resultado.assigned_to,
      // `anexada` só aparece quando foi anexo: quem lê o resultado da regra
      // precisa distinguir "criei" de "acrescentei à pendente" (#5357).
      ...(resultado.anexada ? { anexada: true } : {}),
    },
  };
}

/** `dono_do_lead` (nominal) ou `{ usuario_id }` — o resto é configuração torta. */
function atribuicao(bruto: unknown): AtribuicaoDaTarefa | null {
  if (bruto === "dono_do_lead") return "dono_do_lead";
  if (bruto && typeof bruto === "object" && !Array.isArray(bruto)) {
    const usuarioId = (bruto as { usuario_id?: unknown }).usuario_id;
    if (typeof usuarioId === "string" && usuarioId.trim()) {
      return { usuario_id: usuarioId.trim() };
    }
  }
  return null;
}

registerAction({ type: "create_task", execute });
