import "server-only";
import { z } from "zod";
import { ENTIDADE_ESPERADA_POR_GATILHO } from "@/lib/schemas/webhooks";
import { recorteDoGatilhoCasa } from "@/lib/automation/recorte-do-gatilho";
import { evaluateConditions } from "@/lib/automation/conditions";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import { createAdminClient } from "@/lib/supabase/admin";
import { membrosDaEquipe } from "./fila-do-operador";
import { resolverResponsavel } from "../operacao-entre-areas";
import type { Rascunho } from "./plano";

const funil = z.strictObject({
  field: z.literal("lead.pipeline_id"),
  op: z.literal("eq"),
  value: z.uuid(),
});
const etiqueta = z.strictObject({
  field: z.literal("contact.tags"),
  op: z.literal("contains"),
  value: z.string().min(2).max(80),
});
const perfil = z.object({
  trigger_event: z.literal("lead.created"),
  trigger_config: z.strictObject({
    webhook_source_id: z.uuid(),
    uma_vez_por_contato: z.literal(false).optional(),
  }),
  conditions: z.union([z.tuple([funil]), z.tuple([etiqueta, funil])]),
  actions: z.tuple([
    z.strictObject({
      type: z.literal("create_task"),
      config: z.strictObject({
        titulo: z.string().min(2).max(80),
        vence_em_dias: z.number().int().min(0).max(365),
        prioridade: z.literal("medium"),
        atribuir_a: z.union([z.literal("dono_do_lead"), z.strictObject({ usuario_id: z.uuid() })]),
      }),
    }),
  ]),
});
type Alvo = { id: string } | { nome: string };
async function fonte(c: ContextoPlano, alvo: Alvo, funil: string) {
  await acesso(c, "webhook_sources");
  await acesso(c, "crm_tasks");
  await acesso(c, "pipelines");
  const consulta = c.db
    .from("webhook_sources")
    .select("id,name,default_pipeline_id,is_active")
    .eq("organization_id", c.org)
    .eq("kind", "lead_capture");
  const { data } = await (
    "id" in alvo ? consulta.eq("id", alvo.id) : consulta.ilike("name", termo(alvo.nome))
  )
    .limit(2)
    .throwOnError();
  const x = unico(data, "Confira o nome exato de uma única entrada de contatos.");
  if (x.default_pipeline_id !== funil)
    throw new Impedimento(
      "O destino da entrada e o funil da regra são diferentes. Confira o destino antes de continuar.",
    );
  return { id: x.id, nome: x.name, ativa: x.is_active };
}
export async function resolverTarefaDaEntrada(c: ContextoPlano, p: Rascunho) {
  const r = p.conteudo;
  if (r.recurso !== "automacao" || r.efeito.acao !== "tarefa_de_entrada") return;
  if (!p.destino || p.destino.etapa || r.evento !== "lead.created")
    throw new Impedimento("Use negócio novo e o funil da entrada sem filtro de mudança de etapa.");
  const entrada = await fonte(c, { nome: r.efeito.entrada }, p.destino.funil.id);
  const responsavel = r.efeito.responsavel
    ? await resolverResponsavel(c, r.efeito.responsavel)
    : null;
  return { entrada, responsavel };
}

export function ensaiarCaptacao(regra: unknown) {
  const lido = perfil.safeParse(regra);
  if (!lido.success) return null;
  const r = lido.data;
  const origem = r.trigger_config.webhook_source_id;
  const filtro = r.conditions.length === 2 ? r.conditions[0].value : null;
  const pipeline = r.conditions.length === 2 ? r.conditions[1].value : r.conditions[0].value;
  const passa = (webhookSourceId: string | undefined, pipeline_id: string, tags: string[]) =>
    recorteDoGatilhoCasa(r.trigger_event, r.trigger_config, {}, { webhookSourceId }) &&
    evaluateConditions(r.conditions, { lead: { pipeline_id }, contact: { tags } });
  const tags = filtro ? [filtro] : [];
  return {
    entrada_correta: passa(origem, pipeline, tags),
    outra_entrada: passa("outra", pipeline, tags),
    sem_origem: passa(undefined, pipeline, tags),
    outro_funil: passa(origem, "outro", tags),
    sem_etiqueta: passa(origem, pipeline, []),
  };
}

export async function lerRegraDeCaptacao(c: ContextoPlano, regra: unknown, ativar = false) {
  const lido = perfil.safeParse(regra);
  if (!lido.success) return null;
  const r = lido.data;
  const filtro = r.conditions.length === 2 ? r.conditions[0].value : null;
  const pipeline = r.conditions.length === 2 ? r.conditions[1].value : r.conditions[0].value;
  const entrada = await fonte(c, { id: r.trigger_config.webhook_source_id }, pipeline);
  const { data: f } = await c.db
    .from("crm_pipelines")
    .select("id,name")
    .eq("organization_id", c.org)
    .eq("id", pipeline)
    .eq("is_archived", false)
    .maybeSingle()
    .throwOnError();
  if (!f) throw new Impedimento("Confira o funil ativo desta entrada.");
  const { atribuir_a, titulo, vence_em_dias } = r.actions[0].config;
  let responsavel = null;
  if (typeof atribuir_a !== "string") {
    const m = unico(
      (await membrosDaEquipe(c)).filter((m) => m.user_id === atribuir_a.usuario_id),
      "Confira o responsável desta tarefa na equipe.",
    );
    if (!m.full_name) throw new Impedimento("Confira o nome do responsável na equipe.");
    responsavel = { id: m.user_id, nome: m.full_name };
  }
  if (ativar && (await entradaTemPendencias(c, entrada.id)))
    throw new Impedimento("Há negócios novos na fila. Aguarde o processamento antes de ativar.");
  return { entrada, funil: f, etiqueta: filtro, responsavel, titulo, vence_em_dias };
}

// O motor lê a origem no negócio atual. Uma fila invisível ao membro não deve
// permitir ativação retroativa. Só devolvemos o impedimento, nunca os eventos.
async function entradaTemPendencias(c: ContextoPlano, entrada: string) {
  await acesso(c, "crm_leads");
  const db = createAdminClient();
  const { data: eventos, count } = await db
    .from("event_log")
    .select("entity_id,cartao:payload->>lead_id", { count: "exact" })
    .eq("organization_id", c.org)
    .eq("event_type", "lead.created")
    // Ignore a cópia legada do gatilho do banco, como o motor.
    .eq("entity_kind", ENTIDADE_ESPERADA_POR_GATILHO["lead.created"])
    .in("status", ["pending", "processing"])
    .not("consumed_by", "cs", "{automation-rules}")
    .limit(100)
    .throwOnError();
  if (count !== eventos.length)
    throw new Impedimento("Não foi possível conferir toda a fila. Aguarde o processamento.");
  const ids = new Set<string>();
  for (const e of eventos) {
    const id = z.uuid().safeParse(e.entity_id ?? e.cartao);
    if (!id.success)
      throw new Impedimento("Confira os eventos sem negócio identificado antes de ativar.");
    ids.add(id.data);
  }
  if (!ids.size) return false;
  const { data } = await db
    .from("crm_leads")
    .select("id")
    .eq("organization_id", c.org)
    .in("id", [...ids])
    .eq("source_metadata->>webhook_source_id", entrada)
    .limit(1)
    .throwOnError();
  return data.length > 0;
}
