import { evaluateConditions, type Conditions } from "@/lib/automation/conditions";
import type { PassoEmpresa, Recurso } from "./implantacao-schema";
import { Impedimento } from "./preparar-plano";

// Casos sintéticos derivados do pedido, não dos filtros compilados. Sem inserir
// clientes, produzir eventos, consumir o canal ou ativar a regra na simulação.
export function ensaiarFiltros(
  recurso: Extract<Recurso, { recurso: "automacao" }>,
  destino: PassoEmpresa["destino"],
  conditions: Conditions,
) {
  const tags = recurso.etiqueta ? [recurso.etiqueta] : [];
  const event = { to_stage_id: destino?.etapa?.id, added_tags: tags };
  const dentro = { contact: { tags }, lead: { pipeline_id: destino?.funil.id }, event };
  const fora: Record<string, unknown>[] = [];
  if (recurso.etiqueta) fora.push({ ...dentro, contact: { tags: [] } });
  if (recurso.evento === "contact.tag_added")
    fora.push({ ...dentro, event: { ...event, added_tags: [] } });
  if (recurso.recorte) fora.push({ ...dentro, lead: { pipeline_id: null } });
  if (recurso.recorte?.etapa) fora.push({ ...dentro, event: { ...event, to_stage_id: null } });
  if (
    !fora.length ||
    !evaluateConditions(conditions, dentro) ||
    fora.some((caso) => evaluateConditions(conditions, caso))
  ) {
    throw new Impedimento(
      "Os filtros não passaram na simulação. Revise as condições antes de salvar.",
    );
  }
  return fora.length;
}
