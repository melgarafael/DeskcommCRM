"use client";

import type { NodeProps } from "@xyflow/react";

import type { RFNode } from "@/lib/followup/graph-mappers";
import { nodeBranches } from "@/lib/followup/graph-schema";
import { useT } from "@/hooks/i18n/useT";
import type { ConfigOf } from "../forms/shared";
import { NODE_VISUALS, describeNodeConfig } from "./nodeVisuals";
import { NodeCard } from "./NodeCard";

export function WaitNode({ id, data, selected }: NodeProps<RFNode>) {
  const t = useT();
  return (
    <NodeCard
      id={id}
      visual={NODE_VISUALS.wait}
      label={data.label}
      subtitle={describeNodeConfig("wait", data.config, t)}
      selected={selected}
      errors={data.errors}
      // #5346 — a espera por data tem a saída «Sem data»: sem desenhar os ramos,
      // a aresta que `toReactFlow` liga ao handle `sem_data` não acha bolinha e
      // some do canvas ao reabrir o fluxo. Nos outros modos é 1 ramo e o card
      // mantém a bolinha única do rodapé.
      branches={nodeBranches({ type: "wait", config: data.config as ConfigOf<"wait"> })}
    />
  );
}
