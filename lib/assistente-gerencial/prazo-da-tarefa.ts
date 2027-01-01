import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { SITUACOES_ABERTAS_DA_TAREFA, type Tarefa } from "@/lib/tarefas/tipos";

// O tipo nativo inclui as colunas de recorrência ausentes no snapshot gerado do banco.
type PrazoLido = Pick<
  Tarefa,
  "id" | "title" | "due_date" | "updated_at" | "status" | "recurrence" | "recurrence_source_id"
>;

export const pedidoDePrazo = z.strictObject({
  titulo: z.string().trim().min(2).max(255),
  dia: z.iso.date(),
  hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});

export type PropostaDePrazo = z.infer<typeof pedidoDePrazo> & {
  id: string;
  anterior: string;
  versao: string;
};

export async function proporPrazo(
  org: string,
  usuario: string,
  requestId: string,
  pedido: z.infer<typeof pedidoDePrazo>,
): Promise<{ estado: string } | { proposta: PropostaDePrazo }> {
  const acesso = await requireRole("agent", { requestId, resource: "crm_tasks" });
  if (!acesso.ok || acesso.org.orgId !== org || acesso.user.id !== usuario)
    return { estado: "acesso_restrito" };
  if (pedido.titulo.includes("*")) return { estado: "peca_outro_trecho_do_titulo" };
  const db: SupabaseClient<Database> = await createClient();
  const { data, error } = await db
    .from("crm_tasks")
    .select<string, PrazoLido>(
      "id,title,due_date,updated_at,status,recurrence,recurrence_source_id",
    )
    .eq("organization_id", org)
    .eq("assigned_to", usuario)
    .ilike("title", "%" + pedido.titulo.replace(/[\\%_]/g, (m) => "\\" + m) + "%")
    .limit(2);
  if (error) return { estado: "consulta_indisponivel" };
  if (data.length > 1) return { estado: "varias_tarefas_refine_o_titulo" };
  const tarefa = data[0];
  if (!tarefa) return { estado: "nenhuma_tarefa_visivel_atribuida_a_voce_com_esse_titulo" };
  if (!SITUACOES_ABERTAS_DA_TAREFA.some((s) => tarefa.status === s))
    return { estado: "tarefa_fechada" };
  if (tarefa.recurrence != null || tarefa.recurrence_source_id)
    return { estado: "serie_recorrente_edite_em_tarefas" };
  if (!tarefa.due_date || !tarefa.updated_at)
    return { estado: "sem_prazo_ou_versao_edite_em_tarefas" };
  return {
    proposta: {
      ...pedido,
      titulo: tarefa.title,
      id: tarefa.id,
      anterior: tarefa.due_date,
      versao: tarefa.updated_at,
    },
  };
}
