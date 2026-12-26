import "server-only";
import { Impedimento } from "./preparar-plano";
import type { Recurso as Rotina, PassoEmpresa as Rascunho } from "./implantacao-schema";
import { createAutomationRuleSchema } from "@/lib/schemas/webhooks";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
const invalido = "Não consegui validar a rotina. Revise o pedido antes de salvar.";
function exigir(ok: unknown, erro = invalido): asserts ok {
  if (!ok) throw new Impedimento(erro);
}
function nome(v: string) {
  return v.normalize("NFKC").trim().toLowerCase();
}
export function desenharFluxo(r: Extract<Rotina, { recurso: "fluxo" }>) {
  exigir(r.etapas);
  const nodes: {
    id: string;
    type: string;
    label: string;
    position: { x: number; y: number };
    config: unknown;
  }[] = [];
  function no(type: string, label: string, config: unknown) {
    nodes.push({
      id: "n" + nodes.length,
      type,
      label,
      position: { x: nodes.length * 300, y: 0 },
      config,
    });
  }
  no("trigger", "▶", {});
  for (const e of r.etapas) {
    no("wait", e.espera_minutos + " min", { mode: "fixed", duration_ms: e.espera_minutos * 60000 });
    const label = e.texto.slice(0, 48);
    if (e.acao === "lembrete")
      no("internal_task", label, {
        titulo: e.texto,
        atribuir_a: "dono_do_lead",
        prioridade: "medium",
        vence_em_dias: e.vence_em_dias,
      });
    else no("action", label, { mode: "text", body: e.texto });
  }
  no("end", "■", { outcome: "exhausted" });
  const graph = flowGraphSchema.parse({
    nodes,
    edges: nodes.slice(1).map((n, i) => ({
      id: "e" + i,
      source: nodes[i]!.id,
      target: n.id,
      condition: { type: "always" },
    })),
    settings: { somente_interno: r.etapas.every((e) => e.acao === "lembrete") },
  });
  exigir(validateFlowForPublish(graph).ok, invalido);
  return graph;
}
function acaoDaRotina(r: Extract<Rotina, { recurso: "automacao" }>, fluxo: string | null) {
  const efeito = r.efeito;
  switch (efeito.acao) {
    case "etiquetar":
      return { type: "add_tag", config: { destino: "contato", tags: [efeito.etiqueta] } };
    case "tarefa":
      return {
        type: "create_task",
        config: {
          titulo: efeito.titulo,
          vence_em_dias: efeito.vence_em_dias,
          prioridade: "medium",
          atribuir_a: "dono_do_lead",
        },
      };
    case "iniciar":
      return {
        type: "start_message_flow",
        config: { flow_pointer_id: fluxo, surface: "followup", replace_live_flow: false },
      };
  }
}

export function montarRegra(
  r: Extract<Rotina, { recurso: "automacao" }>,
  fluxo: string | null,
  destino?: Rascunho["destino"],
) {
  exigir(Boolean(r.recorte) === Boolean(destino), invalido);
  exigir(r.etiqueta || destino, invalido);
  exigir((r.evento === "lead.stage_changed") === Boolean(destino?.etapa), invalido);
  if (r.evento === "contact.tag_added")
    exigir(r.etiqueta && !destino && r.efeito.acao !== "tarefa");
  if (r.efeito.acao === "iniciar") exigir(fluxo);
  if (r.efeito.acao === "etiquetar" && r.etiqueta)
    exigir(nome(r.etiqueta) !== nome(r.efeito.etiqueta), invalido);
  return createAutomationRuleSchema.parse({
    name: r.nome,
    trigger_event: r.evento,
    trigger_config: {},
    conditions: [
      ...(r.evento === "contact.tag_added"
        ? [
            {
              field: "event.added_tags",
              op: "contains",
              value: r.etiqueta,
            },
          ]
        : []),
      ...(r.etiqueta ? [{ field: "contact.tags", op: "contains", value: r.etiqueta }] : []),
      ...(destino ? [{ field: "lead.pipeline_id", op: "eq", value: destino.funil.id }] : []),
      ...(destino?.etapa
        ? [{ field: "event.to_stage_id", op: "eq", value: destino.etapa.id }]
        : []),
    ],
    actions: [acaoDaRotina(r, fluxo)],
  });
}
