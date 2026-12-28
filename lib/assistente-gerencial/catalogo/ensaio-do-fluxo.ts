import type { FlowGraph, FlowNode } from "@/lib/followup/graph-schema";
import { processNode, type NodeResult } from "@/lib/followup/node-handlers";

/** Exercita apenas as decisões puras do motor. O worker que aplica efeitos não participa. */
export function ensaiarFluxo(grafo: FlowGraph) {
  const inicio = new Date("2026-01-05T12:00:00Z");
  let agora = inicio;
  const passos: { etapa: string; tipo: string; minuto: number }[] = [];
  const vistos = new Set<string>();
  const gatilhos = grafo.nodes.filter((n) => n.type === "trigger");
  let no: FlowNode | undefined = gatilhos.length === 1 ? gatilhos[0] : undefined;
  const resultado = (estado: string) => ({ estado, passos });
  while (no && !vistos.has(no.id)) {
    const node: FlowNode = no;
    vistos.add(node.id);
    passos.push({
      etapa: node.label,
      tipo: node.type,
      minuto: (agora.getTime() - inicio.getTime()) / 60000,
    });
    if (
      (node.type === "wait" && (node.config.mode !== "fixed" || node.config.ate_o_horario)) ||
      !["trigger", "wait", "end", "action", "internal_task"].includes(node.type)
    )
      return resultado("parcial_etapa_depende_do_contexto");
    if (node.type !== "end") {
      const saidas = grafo.edges.filter((e) => e.source === node.id);
      if (saidas.length !== 1 || saidas[0]?.condition.type !== "always")
        return resultado("parcial_conexao_ausente_ou_condicional");
    }
    const rodar = (waitElapsed: boolean): NodeResult =>
      processNode({
        node,
        edges: grafo.edges,
        clock: () => agora,
        waitElapsed,
        enrollment: {
          id: "ensaio",
          organization_id: "ensaio",
          pointer_id: "ensaio",
          version_id: "ensaio",
          contact_id: "ficticio",
          conversation_id: null,
          current_node_id: node.id,
          status: "active",
          next_eval_at: agora.toISOString(),
          claimed_until: null,
          attempts: 0,
          max_attempts: 5,
          last_error: null,
          steps_taken: vistos.size - 1,
          outcome: null,
          cancel_reason: null,
          started_at: inicio.toISOString(),
          completed_at: null,
          updated_at: agora.toISOString(),
        },
        lead: { lead_stage: null, tags: [], steps_taken: vistos.size - 1, last_outcome: null },
      });
    let decisao = rodar(false);
    if (decisao.kind === "wait") {
      agora = decisao.next_eval_at;
      decisao = rodar(true);
    }
    if (decisao.kind === "complete") {
      const fim = node.type === "end" && node.config.ao_finalizar;
      return resultado(
        fim && fim.tipo !== "nada" ? "parcial_efeito_ao_finalizar" : "chegou_ao_fim",
      );
    }
    if (decisao.kind === "enqueue_turn") return resultado("parcial_requer_turno_externo");
    if (decisao.kind !== "advance") return resultado("parcial_sem_avanco");
    const destino: string = decisao.next_node_id;
    no = grafo.nodes.find((n) => n.id === destino);
  }
  return resultado(no ? "parcial_ciclo" : "parcial_etapa_ausente");
}
