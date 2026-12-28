"use client";

import { Badge } from "@/components/ui/badge";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import { avisosDeConexao } from "@/lib/followup/avisos-de-conexao";
import { Warning } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";

/**
 * #6633 — o aviso visível do rascunho: nó sem ligação e aresta que não pousa
 * em ramo nenhum. Fica na barra do canvas, lido a cada mudança do grafo, e
 * some sozinho quando a pessoa liga o nó ou conserta a aresta.
 */
export function AvisosDeConexao({ graph }: { graph: FlowGraph }) {
  const t = useT();
  const avisos = avisosDeConexao(graph);
  if (avisos.length === 0) return null;

  const rotuloPorNo = new Map(graph.nodes.map((n) => [n.id, n.label]));
  const soltos = avisos
    .filter((a) => a.code === "no_desconectado")
    .map((a) => rotuloPorNo.get(a.node_id) ?? a.node_id);
  const invalidas = avisos.filter((a) => a.code === "aresta_invalida").length;

  const partes = [
    soltos.length > 0 ? `${t("Nós sem conexão:")} ${soltos.join(", ")}` : null,
    invalidas > 0 ? `${t("Conexões inválidas:")} ${invalidas}` : null,
  ].filter((parte): parte is string => parte !== null);
  const texto = partes.join(" · ");

  return (
    <Badge variant="warning" data-testid="avisos-de-conexao" title={texto}>
      <Warning size={12} aria-hidden className="mr-1" />
      {texto}
    </Badge>
  );
}
