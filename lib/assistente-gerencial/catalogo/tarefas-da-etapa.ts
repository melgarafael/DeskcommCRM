import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";

const atribuicao = z.object({
  type: z.literal("create_task"),
  config: z.object({
    atribuir_a: z.union([
      z.enum(["dono_do_lead", "dono_da_carteira"]),
      z.object({ usuario_id: z.uuid() }),
    ]),
  }),
});

export function atribuicaoDasTarefas(acoes: unknown) {
  return (Array.isArray(acoes) ? acoes : []).flatMap((acao, i) => {
    const lida = atribuicao.safeParse(acao);
    if (!lida.success) return [];
    const alvo = lida.data.config.atribuir_a;
    return [{ ordem: i + 1, responsavel: typeof alvo === "string" ? alvo : "pessoa_definida" }];
  });
}

const reciboDeTarefa = z.object({
  type: z.literal("create_task"),
  status: z.literal("success"),
  detail: z.object({ task_id: z.uuid(), assigned_to: z.uuid(), anexada: z.boolean().optional() }),
});

// O recibo descreve o instante da execução. A tarefa e o negócio podem ter
// mudado desde então. Só comparamos responsáveis após reler os dois pela sessão.
export async function conferirTarefasDaEtapa(
  db: SupabaseClient<Database>,
  org: string,
  eventoId: string | null,
  contato: string | null,
  resultados: unknown[],
  eventoDoNegocio: "lead.created" | "lead.stage_changed" = "lead.stage_changed",
) {
  if (!eventoId || !contato) return { estado: "sem_vinculo_verificavel" };
  const evento = await db
    .from("event_log")
    .select("entity_id")
    .eq("organization_id", org)
    .eq("id", eventoId)
    .eq("event_type", eventoDoNegocio)
    .eq("entity_kind", "crm_lead")
    .maybeSingle();
  if (evento.error) return { estado: "consulta_indisponivel" };
  if (!evento.data?.entity_id)
    return {
      estado:
        eventoDoNegocio === "lead.created"
          ? "sem_evento_visivel_de_criacao"
          : "sem_evento_visivel_de_mudanca_de_etapa",
    };
  const negocio = await db
    .from("crm_leads")
    .select("id,owner_user_id")
    .eq("organization_id", org)
    .eq("id", evento.data.entity_id)
    .eq("contact_id", contato)
    .maybeSingle();
  if (negocio.error) return { estado: "consulta_indisponivel" };
  if (!negocio.data) return { estado: "negocio_do_evento_sem_vinculo_visivel" };
  const recibos = resultados.flatMap((r, i) => {
    const t = reciboDeTarefa.safeParse(r);
    return t.success ? [{ ordem: i + 1, ...t.data.detail }] : [];
  });
  const origem =
    eventoDoNegocio === "lead.created" ? "criacao_do_negocio" : "mudanca_de_etapa_do_negocio";
  if (!recibos.length)
    return {
      origem,
      negocio_tem_dono_agora: Boolean(negocio.data.owner_user_id),
      estado: "sem_recibo_de_criacao_verificavel",
    };
  const tarefas = await db
    .from("crm_tasks")
    .select("id,assigned_to,status")
    .eq("organization_id", org)
    .eq("lead_id", negocio.data.id)
    .eq("contact_id", contato)
    .in(
      "id",
      recibos.map((t) => t.task_id),
    );
  if (tarefas.error) return { origem, estado: "consulta_indisponivel" };
  const dono = negocio.data.owner_user_id;
  return {
    origem,
    tarefas: recibos.map((r) => {
      const t = tarefas.data.find((t) => t.id === r.task_id);
      return t
        ? {
            ordem: r.ordem,
            estado: "tarefa_conferida" as const,
            ...(r.anexada && { anexada_a_pendente: true }),
            situacao: t.status,
            mesmo_responsavel_do_recibo: t.assigned_to === r.assigned_to,
            atribuida_ao_dono_atual_do_negocio: Boolean(dono && t.assigned_to === dono),
          }
        : { ordem: r.ordem, estado: "tarefa_do_recibo_sem_vinculo_visivel" as const };
    }),
  };
}
