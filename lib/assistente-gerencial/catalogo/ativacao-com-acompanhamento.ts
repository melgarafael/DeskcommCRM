import "server-only";
import { eventosPendentesDaRegra } from "../fila-da-regra";
import { z } from "zod";
import type { Database } from "@/lib/database.types";
import { tipoDoNo } from "@/lib/followup/eventos-legiveis";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
import { adicionarEtiqueta, regraInterna } from "./regra-interna";
import { acesso, Impedimento, semDisparo, type ContextoPlano } from "./preparar-plano";
import type { Passo } from "./plano";

type Regra = Pick<
  Database["public"]["Tables"]["automation_rules"]["Row"],
  | "id"
  | "name"
  | "is_active"
  | "updated_at"
  | "trigger_event"
  | "trigger_config"
  | "conditions"
  | "actions"
>;
const iniciar = z.strictObject({
  type: z.literal("start_message_flow"),
  config: z.strictObject({
    flow_pointer_id: z.uuid(),
    surface: z.literal("followup").optional(),
    replace_live_flow: z.literal(false).optional(),
  }),
});
const configuracao = z.object({
  trigger_event: z.enum(["lead.created", "lead.won", "lead.lost"]),
  trigger_config: z.strictObject({
    webhook_source_id: z.null().optional(),
    uma_vez_por_contato: z.literal(false).optional(),
  }),
  conditions: z.union([regraInterna.shape.conditions, z.tuple([])]),
  actions: z.union([z.tuple([iniciar]), z.tuple([adicionarEtiqueta, iniciar])]),
});

export function configuracaoParaAtivacao(r: Regra) {
  const lida = configuracao.safeParse(r);
  if (!lida.success)
    throw new Impedimento(
      "Confira o gatilho, os filtros e as ações desta regra no editor antes de mudar seu estado.",
    );
  const { actions, conditions, trigger_event } = lida.data;
  const inicio = actions.length === 2 ? actions[1] : actions[0];
  const saida = actions.length === 2 ? actions[0].config.tags[0] : null;
  return { inicio, saida, conditions, trigger_event };
}

export async function revisarRegraComFluxo(
  c: ContextoPlano,
  r: Regra,
  ativa: boolean,
): Promise<Extract<Passo, { tipo: "regra" }>> {
  const { inicio, saida, conditions, trigger_event } = configuracaoParaAtivacao(r);
  await acesso(c, "followup_flows");
  const { data: f } = await c.db
    .from("followup_flow_pointers")
    .select("id,name,status,active_version_id")
    .eq("organization_id", c.org)
    .eq("surface", "followup")
    .eq("id", inicio.config.flow_pointer_id)
    .maybeSingle()
    .throwOnError();
  if (!f || f.status !== "active" || !f.active_version_id)
    throw new Impedimento("Abra o follow-up e confira a publicação antes de ativar a regra.");
  const { data: v } = await c.db
    .from("followup_flow_versions")
    .select("graph")
    .eq("organization_id", c.org)
    .eq("pointer_id", f.id)
    .eq("id", f.active_version_id)
    .maybeSingle()
    .throwOnError();
  const grafo = flowGraphSchema.safeParse(v?.graph);
  if (!grafo.success || !validateFlowForPublish(grafo.data).ok)
    throw new Impedimento("Confira a versão publicada do follow-up no editor.");
  if (ativa && saida) await semDisparo(c, ["contact.tag_added", "contact.updated"]);
  // Eventos do gatilho antes da avaliação individual do filtro. A fila muda enquanto a revisão está aberta.
  const pendentes = ativa ? await eventosPendentesDaRegra(c, trigger_event) : undefined;
  return {
    tipo: "regra",
    id: r.id,
    nome: r.name,
    versao: r.updated_at,
    ativa,
    entrada: conditions[0]?.value ?? null,
    saida,
    acompanhamento: {
      id: f.id,
      nome: f.name,
      publicacao: f.active_version_id,
      evento: trigger_event,
      tipos_de_passo: [...new Set(grafo.data.nodes.map((n) => tipoDoNo(n.type)))],
    },
    ...(pendentes !== undefined ? { pendentes } : {}),
  };
}
