/**
 * O EMPREENDIMENTO DE UM LEAD — uma regra só, para a roleta e para o painel.
 *
 * O empreendimento é o FUNIL em que o lead está. A exceção: os leads com a
 * etiqueta `safira-base-antiga` foram clonados do funil da Safira para o da
 * Tabatinga na importação, e contam como Safira onde quer que estejam.
 *
 * Puro de propósito: a roleta (servidor), o botão do card e o painel perguntam
 * aqui, e a resposta não pode depender de quem pergunta.
 */
import type { FilaDaRoleta } from "./config";

export const TAG_SAFIRA_BASE_ANTIGA = "safira-base-antiga";

export interface LeadParaEmpreendimento {
  pipeline_id: string | null;
  tags: readonly string[] | null;
}

export type Empreendimento =
  | { tipo: "safira_base_antiga" }
  | { tipo: "funil"; pipeline_id: string };

export function empreendimentoDoLead(lead: LeadParaEmpreendimento): Empreendimento | null {
  if ((lead.tags ?? []).some((t) => t.trim().toLowerCase() === TAG_SAFIRA_BASE_ANTIGA)) {
    return { tipo: "safira_base_antiga" };
  }
  return lead.pipeline_id ? { tipo: "funil", pipeline_id: lead.pipeline_id } : null;
}

/**
 * A fila da roleta que atende o lead, ou `null` quando nenhuma cobre o
 * empreendimento dele. Lead da base antiga da Safira só cai na fila marcada com
 * `incluir_tag_safira` — nunca na fila do funil onde ele foi clonado.
 */
export function filaDoLead<F extends Pick<FilaDaRoleta, "empreendimentos" | "incluir_tag_safira">>(
  lead: LeadParaEmpreendimento,
  filas: readonly F[],
): F | null {
  const emp = empreendimentoDoLead(lead);
  if (!emp) return null;
  if (emp.tipo === "safira_base_antiga") return filas.find((f) => f.incluir_tag_safira) ?? null;
  return filas.find((f) => f.empreendimentos.some((e) => e.pipeline_id === emp.pipeline_id)) ?? null;
}
