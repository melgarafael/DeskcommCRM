"use client";

import { getSmoothStepPath, type ConnectionLineComponentProps } from "@xyflow/react";
import { raioDaConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";

/** A prévia usa o mesmo traçado das arestas prontas nos três canvases. */
export function LinhaConexaoCanvas({
  estilo,
  fromX,
  fromY,
  toX,
  toY,
  fromPosition,
  toPosition,
  connectionLineStyle,
}: ConnectionLineComponentProps & { estilo: EstiloConexao }) {
  const [path] = getSmoothStepPath({
    sourceX: fromX,
    sourceY: fromY,
    targetX: toX,
    targetY: toY,
    sourcePosition: fromPosition,
    targetPosition: toPosition,
    borderRadius: raioDaConexao(estilo),
  });
  return (
    <path
      d={path}
      fill="none"
      className="react-flow__connection-path"
      style={connectionLineStyle}
    />
  );
}
