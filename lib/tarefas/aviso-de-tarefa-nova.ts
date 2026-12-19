/**
 * O PUSH DE TAREFA NOVA ao responsável — um só, para toda porta que cria tarefa.
 *
 * Antes ele morava só em `criarTarefaInterna` (automação e follow-up). A tarefa
 * criada pela API (tela e token) e pela ferramenta MCP `criar_tarefa` nascia
 * calada: a "tarefa de ligação" que uma integração cria para a vendedora só
 * aparecia quando ela abria a lista, ou quando o lembrete de prazo gritava.
 *
 * Não avisa quem criou a tarefa para si mesmo: ele acabou de vê-la. Falha de
 * push não desfaz nada — a tarefa já está gravada; o motivo fica no log e no
 * `push.entrega` do funil (`lib/notifications/web_push.ts`).
 */
import { logger } from "@/lib/logger";
import { truncar } from "@/lib/notifications/push_payload";
import { enviarPushAoUsuario } from "@/lib/notifications/web_push";
import { HREF_MINHAS_TAREFAS } from "@/lib/tarefas/tipos";

export async function avisarResponsavelDaTarefaNova(pedido: {
  organizationId: string;
  tarefaId: string;
  titulo: string;
  responsavel: string | null | undefined;
  criadoPor?: string | null;
}): Promise<void> {
  if (!pedido.responsavel) return;
  if (pedido.criadoPor && pedido.criadoPor === pedido.responsavel) return;
  try {
    await enviarPushAoUsuario(pedido.organizationId, pedido.responsavel, {
      title: "Nova tarefa",
      body: truncar(pedido.titulo),
      tag: `task:${pedido.tarefaId}`,
      href: HREF_MINHAS_TAREFAS,
    });
  } catch (err) {
    logger.warn("task_push_failed", {
      organization_id: pedido.organizationId,
      task_id: pedido.tarefaId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
