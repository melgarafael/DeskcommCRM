import "server-only";
import { z } from "zod";
import { acesso, Impedimento, type ContextoPlano } from "./preparar-plano";
import { eventosPendentesDaRegra } from "./fila-da-regra";
import type { Passo } from "./plano";
import type { Database } from "@/lib/database.types";

type Regra = Pick<
  Database["public"]["Tables"]["automation_rules"]["Row"],
  "id" | "name" | "updated_at" | "trigger_event" | "trigger_config" | "actions" | "conditions"
>;
const funil = z.strictObject({
  field: z.literal("lead.pipeline_id"),
  op: z.literal("eq"),
  value: z.uuid(),
});
const etapa = z.strictObject({
  field: z.literal("event.to_stage_id"),
  op: z.literal("eq"),
  value: z.uuid(),
});
const etiqueta = z.strictObject({
  field: z.literal("contact.tags"),
  op: z.literal("contains"),
  value: z.string().min(2).max(80),
});
const recorteDeEtapa = z.object({
  trigger_event: z.literal("lead.stage_changed"),
  trigger_config: z.strictObject({
    webhook_source_id: z.null().optional(),
    uma_vez_por_contato: z.literal(false).optional(),
  }),
  conditions: z.union([z.tuple([funil, etapa]), z.tuple([etiqueta, funil, etapa])]),
});
const perfil = recorteDeEtapa.extend({
  actions: z.tuple([
    z.strictObject({
      type: z.literal("create_task"),
      config: z.strictObject({
        titulo: z.string().min(2).max(80),
        vence_em_dias: z.number().int().min(0).max(365),
        atribuir_a: z.literal("dono_do_lead"),
        prioridade: z.literal("medium"),
      }),
    }),
  ]),
});

export async function lerTarefaDaEtapa(
  c: ContextoPlano,
  regra: Pick<Regra, "actions" | "conditions" | "trigger_config" | "trigger_event">,
) {
  const perfilLido = perfil.safeParse(regra);
  if (!perfilLido.success) return null;
  await acesso(c, "crm_tasks");

  const { entrada, filtros, funil, etapa } = await lerDestino(c, perfilLido.data.conditions);
  const { titulo, vence_em_dias } = perfilLido.data.actions[0].config;
  return { entrada, filtros, tarefa: { funil, etapa, titulo, vence_em_dias } };
}

/** Apenas a leitura do filtro. A autorização de ativação continua exigindo a ação de tarefa. */
export async function lerRecorteDeEtapa(
  c: ContextoPlano,
  regra: Pick<Regra, "conditions" | "trigger_config" | "trigger_event">,
) {
  const lido = recorteDeEtapa.safeParse(regra);
  return lido.success ? lerDestino(c, lido.data.conditions) : null;
}

async function lerDestino(c: ContextoPlano, filtros: z.infer<typeof recorteDeEtapa>["conditions"]) {
  await acesso(c, "pipelines");
  await acesso(c, "pipeline_stages");
  const [idFunil, idEtapa] =
    filtros.length === 3
      ? [filtros[1].value, filtros[2].value]
      : [filtros[0].value, filtros[1].value];
  const [f, e] = await Promise.all([
    c.db
      .from("crm_pipelines")
      .select("id,name")
      .eq("organization_id", c.org)
      .eq("id", idFunil)
      .eq("is_archived", false)
      .maybeSingle()
      .throwOnError(),
    c.db
      .from("crm_stages")
      .select("id,name")
      .eq("organization_id", c.org)
      .eq("pipeline_id", idFunil)
      .eq("id", idEtapa)
      .eq("is_archived", false)
      .maybeSingle()
      .throwOnError(),
  ]);
  if (!f.data || !e.data) throw new Impedimento("Confira o funil e a etapa desta regra no editor.");

  return {
    entrada: filtros.length === 3 ? filtros[0].value : null,
    filtros,
    funil: { id: f.data.id, name: f.data.name },
    etapa: { id: e.data.id, name: e.data.name },
  };
}
export async function revisarRegraDeTarefa(
  c: ContextoPlano,
  regra: Regra,
  ativa: boolean,
): Promise<Extract<Passo, { tipo: "regra" }> | null> {
  const configuracao = await lerTarefaDaEtapa(c, regra);
  if (!configuracao) {
    if (regra.trigger_event !== "lead.created") return null;
    const { lerRegraDeCaptacao } = await import("./catalogo/tarefa-da-entrada");
    const tarefa = await lerRegraDeCaptacao(c, regra, ativa);
    if (!tarefa) return null;
    return {
      tipo: "regra",
      id: regra.id,
      nome: regra.name,
      versao: regra.updated_at,
      ativa,
      entrada: tarefa.etiqueta,
      saida: null,
      tarefa_da_entrada: tarefa,
    };
  }
  if (ativa && (await eventosPendentesDaRegra(c, regra.trigger_event)) > 0)
    throw new Impedimento(
      "Há mudanças de etapa na fila. Aguarde o processamento antes de ativar a regra.",
    );
  return {
    tipo: "regra",
    id: regra.id,
    nome: regra.name,
    versao: regra.updated_at,
    ativa,
    entrada: configuracao.entrada,
    saida: null,
    tarefa_da_etapa: configuracao.tarefa,
  };
}
