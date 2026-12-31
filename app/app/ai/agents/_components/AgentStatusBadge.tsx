"use client";
import { Badge } from "@/components/ui/badge";
import { estadoDoAgente } from "@/lib/ai/agents/no-ar";
import { estadoDoAgenteDeVoz } from "@/lib/ai/agents/regua-do-agente-de-voz";
import type { AgentRow } from "@/hooks/ai/useAgent";
import { useT } from "@/hooks/i18n/useT";

export type AgentStatus = "published" | "draft" | "paused" | "archived" | "invalid";

/** Voice runs from the active registration. Messaging requires a published version. */
export function deriveAgentStatus(agent: AgentRow): AgentStatus {
  const facts = { ...agent, paused_at: agent.paused_at ?? null };
  switch (agent.channel === "voice" ? estadoDoAgenteDeVoz(facts) : estadoDoAgente(facts)) {
    case "pausado":
      return "paused";
    case "arquivado":
      return "archived";
    case "no_ar":
    case "no_ar_legado":
      return "published";
    case "parado":
      return "draft";
  }
}

const LABEL: Record<AgentStatus, string> = {
  published: "Publicado",
  draft: "Rascunho",
  paused: "Pausado",
  archived: "Arquivado",
  invalid: "Inválido",
};

const VARIANT: Record<AgentStatus, "default" | "secondary" | "outline" | "destructive"> = {
  published: "default",
  draft: "secondary",
  paused: "outline",
  archived: "outline",
  invalid: "destructive",
};

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const t = useT();
  return (
    <Badge variant={VARIANT[status]} aria-label={`status: ${t(LABEL[status])}`}>
      {t(LABEL[status])}
    </Badge>
  );
}
