import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { PAPEL_MINIMO_DA_CENTRAL } from "@/lib/ai/inbox-destino";
import { relogio } from "./horario";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import {
  decidirLembreteDeTarefa,
  lerPreferenciaDeLembrete,
  TIPOS_DE_AVISO_DE_TAREFA,
} from "@/lib/tarefas/preferencia-de-lembrete";

// O modelo só informa um trecho do título. Conta, empresa e destinatário vêm da sessão.
export async function conferirLembrete(
  org: string,
  usuario: string,
  requestId: string,
  titulo: string | null,
  fuso?: string,
) {
  const indisponivel = { estado: "consulta_indisponivel" };
  try {
    const acesso = await requireRole("viewer", { requestId, resource: "crm_tasks" });
    if (!acesso.ok || acesso.org.orgId !== org || acesso.user.id !== usuario)
      return { estado: "acesso_restrito" };
    const db: SupabaseClient<Database> = await createClient();
    const perfil = await db.auth.getUser();
    if (perfil.error || perfil.data.user?.id !== usuario) return indisponivel;
    const pref = lerPreferenciaDeLembrete(perfil.data.user.user_metadata);
    const preferencias = {
      antes_do_prazo_minutos: pref.task_due ? pref.antecedencia_min : null,
      ao_vencer: pref.task_overdue,
    };
    if (titulo === null) return { preferencias };

    // O "*" também é um curinga no PostgREST. Não ampliar uma busca ambígua.
    if (titulo.includes("*")) return { estado: "peca_outro_trecho_do_titulo" };
    const tarefas = await db
      .from("crm_tasks")
      .select("id,due_date,status")
      .eq("organization_id", org)
      .eq("assigned_to", usuario)
      .ilike("title", "%" + titulo.replace(/[\\%_]/g, (m) => "\\" + m) + "%")
      .limit(2);
    if (tarefas.error) return indisponivel;
    if (tarefas.data.length > 1) return { estado: "varias_tarefas_refine_o_titulo" };
    const tarefa = tarefas.data[0];
    if (!tarefa) return { estado: "nenhuma_tarefa_visivel_atribuida_a_voce_com_esse_titulo" };
    if (!tarefa.due_date) return { preferencias, situacao: tarefa.status, estado: "sem_prazo" };

    const agora = new Date();
    const data = relogio(fuso, acesso.user.idioma);
    const prazo = new Date(tarefa.due_date);
    const emAberto = tarefa.status === "pending" || tarefa.status === "in_progress";
    const leitura = {
      preferencias,
      situacao: tarefa.status,
      fuso: data.resolvedOptions().timeZone,
      consulta: data.format(agora),
      prazo: data.format(prazo),
      inicio_da_janela_atual:
        emAberto && pref.task_due
          ? data.format(prazo.getTime() - pref.antecedencia_min * 60_000)
          : null,
      regra_no_momento: emAberto ? decidirLembreteDeTarefa(tarefa, agora, pref) : null,
    };
    const central = await requireRole(PAPEL_MINIMO_DA_CENTRAL, {
      requestId,
      resource: "agent_inbox_items",
    });
    if (!central.ok || central.org.orgId !== org || central.user.id !== usuario)
      return { ...leitura, central: "acesso_restrito" };

    // Um aviso de outro prazo ou de outro responsável não comprova o aviso desta ocasião.
    const avisos = await db
      .from("agent_inbox_items")
      .select("kind,created_at,status")
      .eq("organization_id", org)
      .eq("para_user_id", usuario)
      .eq("ref_kind", "task")
      .eq("ref_id", tarefa.id)
      .eq("task_reminder_due_at", tarefa.due_date)
      .in("kind", TIPOS_DE_AVISO_DE_TAREFA)
      .order("created_at", { ascending: false })
      .limit(2);
    if (avisos.error) return { ...leitura, central: "consulta_indisponivel" };
    return {
      ...leitura,
      avisos_na_central_para_este_prazo: avisos.data.map((aviso) => ({
        tipo: aviso.kind,
        registro: data.format(new Date(aviso.created_at)),
        situacao: aviso.status,
      })),
    };
  } catch {
    return indisponivel;
  }
}
