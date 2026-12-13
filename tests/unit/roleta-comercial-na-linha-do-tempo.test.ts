import { describe, expect, it } from "vitest";

import { ACTIVITY_LABELS } from "@/lib/leads/activity-vocabulary";
import { agrupaTimeline } from "@/lib/leads/timeline-grouping";
import { ATIVIDADE_DA_ROLETA, MODULO_DA_ROLETA } from "@/lib/painel-comercial/roleta-servidor";
import type { TimelineItemView } from "@/lib/types/contacts";

/**
 * A linha da roleta de corretores (painel comercial) é DECISÃO de uma pessoa:
 * quem recebeu o lead, se alguém foi pulado e por quê. Ela nunca some num
 * bloco de "N ações", mesmo cercada por outras ações da mesma pessoa.
 */
let n = 0;
function item(over: Partial<TimelineItemView> = {}): TimelineItemView {
  n += 1;
  return {
    id: `r${n}`,
    organization_id: "org",
    lead_id: "lead",
    contact_id: "contato",
    source_module: "leads",
    source_id: null,
    type: "lead_edited",
    payload: {},
    metadata: {},
    performed_at: "2026-12-14T10:00:00Z",
    performed_by_user_id: "u1",
    actor_kind: "user",
    actor_agent_id: null,
    reason: null,
    evidence: null,
    ...over,
  };
}

describe("roleta comercial na linha do tempo", () => {
  it("tem rótulo próprio no vocabulário", () => {
    expect(ACTIVITY_LABELS[ATIVIDADE_DA_ROLETA]).toBe("Roleta de corretores");
  });

  it("nunca colapsa entre ações da mesma pessoa no mesmo minuto", () => {
    const blocos = agrupaTimeline([
      item({ performed_at: "2026-12-14T10:00:30Z" }),
      item({
        performed_at: "2026-12-14T10:00:20Z",
        type: ATIVIDADE_DA_ROLETA,
        source_module: MODULO_DA_ROLETA,
        payload: { tipo: "roleta", fila_id: "tabatinga", corretor_id: "p1" },
      }),
      item({ performed_at: "2026-12-14T10:00:10Z" }),
    ]);
    expect(blocos).toHaveLength(3);
    expect(blocos[1]).toMatchObject({ tipo: "item" });
  });
});
