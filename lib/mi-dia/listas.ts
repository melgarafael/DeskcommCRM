/**
 * AS TRÊS LISTAS DE "MI DÍA" (fork, dez/2026) — funções puras, sem rede.
 *
 * Mi día não cria dado nem regra nova: junta, na tela de quem atende, três
 * leituras que o sistema já faz.
 *
 *  - HOJE: tarefas em aberto da pessoa, com prazo até o fim de hoje (as
 *    atrasadas entram: o que venceu ontem também é do dia de hoje).
 *  - RESPONDERAM: conversas da pessoa com mensagem não lida do cliente.
 *  - POR CAIR: conversas abertas da pessoa sem nenhuma mensagem há 7 dias ou mais.
 */

export const DIAS_SEM_CONTATO = 7;

export interface TarefaDoDia {
  id: string;
  title: string;
  due_date: string | null;
  status: string;
  contact_id: string | null;
}

export interface ConversaDoDia {
  id: string;
  last_message_at: string | null;
  last_message_preview?: string | null;
  unread_count_for_assignee?: number | null;
  contacts?: { display_name?: string | null; name?: string | null } | null;
}

/** O fim do dia local de `agora` (23:59:59.999). */
export function fimDoDia(agora: Date): Date {
  const d = new Date(agora);
  d.setHours(23, 59, 59, 999);
  return d;
}

export function tarefasDeHoje(tarefas: readonly TarefaDoDia[], agora: Date): TarefaDoDia[] {
  const limite = fimDoDia(agora).getTime();
  return tarefas
    .filter((t) => t.due_date && Date.parse(t.due_date) <= limite)
    .filter((t) => t.status === "pending" || t.status === "in_progress")
    .sort((a, b) => Date.parse(a.due_date!) - Date.parse(b.due_date!));
}

export function quemRespondeu(conversas: readonly ConversaDoDia[]): ConversaDoDia[] {
  return conversas
    .filter((c) => (c.unread_count_for_assignee ?? 0) > 0)
    .sort((a, b) => Date.parse(b.last_message_at ?? "0") - Date.parse(a.last_message_at ?? "0"));
}

export function diasSemContato(c: ConversaDoDia, agora: Date): number | null {
  if (!c.last_message_at) return null;
  return Math.floor((agora.getTime() - Date.parse(c.last_message_at)) / 86_400_000);
}

export function porCair(conversas: readonly ConversaDoDia[], agora: Date): ConversaDoDia[] {
  return conversas
    .filter((c) => (c.unread_count_for_assignee ?? 0) === 0)
    .filter((c) => {
      const dias = diasSemContato(c, agora);
      return dias !== null && dias >= DIAS_SEM_CONTATO;
    })
    .sort((a, b) => Date.parse(a.last_message_at!) - Date.parse(b.last_message_at!));
}
