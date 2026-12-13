import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LeadTimeline } from "@/components/kanban/LeadTimeline";
import type { TimelineItemView } from "@/lib/types/contacts";

/**
 * O resumo da ligação do 3C (fork) aparece na linha do tempo do card, com as
 * quebras de linha, lido do PAYLOAD (o que a cascata de LGPD redige).
 */
function item(payload: Record<string, unknown>): TimelineItemView {
  return {
    id: "atv-1",
    organization_id: "org",
    lead_id: "lead-1",
    contact_id: "contato-1",
    source_module: "tres_c_transcricao",
    source_id: "00000000-0000-5000-8000-000000000000",
    type: "note",
    payload,
    metadata: {},
    performed_at: "2026-12-08T15:00:00.000Z",
    performed_by_user_id: null,
    actor_kind: "system",
    actor_agent_id: null,
    reason: "Resumo da ligação do 3C (Visita agendada) [3C chamada-777]",
    evidence: null,
  } as TimelineItemView;
}

function longa(leadId: string, resumo: string): TimelineItemView[] {
  const outros = Array.from({ length: 30 }, (_, i) => ({
    ...item({}),
    lead_id: leadId,
    contact_id: null,
    id: `atv-x${i}`,
    source_module: "crm",
    type: "lead_edited",
    reason: `edição ${i}`,
    performed_at: new Date(Date.parse("2026-12-08T15:00:00.000Z") - (i + 1) * 3_600_000).toISOString(),
  })) as TimelineItemView[];
  return [{ ...item({ resumo_da_ligacao: resumo }), lead_id: leadId, contact_id: null }, ...outros];
}

describe("LeadTimeline · resumo da ligação do 3C", () => {
  it("mostra o resumo com as quebras de linha", () => {
    const resumo = "Interesse: conhecer o decorado.\nPróximo passo: visita no sábado às 10h.";
    const { container } = render(
      <LeadTimeline itens={[item({ resumo_da_ligacao: resumo })]} chegouAoVivo={new Set()} isLoading={false} isError={false} />,
    );
    const bloco = container.querySelector("[data-resumo-da-ligacao]");
    expect(bloco?.textContent).toBe(resumo);
    expect(bloco?.className).toContain("whitespace-pre-line");
    expect(screen.getByText(/\[3C chamada-777\]/)).toBeTruthy();
  });

  const resumoLongo = "Interesse: apartamento no litoral.\nPróximo passo: enviar tabela.";

  it("no meio de uma linha do tempo longa, o resumo não fica escondido num bloco de dia (qualquer negócio, sem piloto)", () => {
    for (const lead of ["lead-qualquer", "outro-lead"]) {
      const { container, unmount } = render(
        <LeadTimeline itens={longa(lead, resumoLongo)} chegouAoVivo={new Set()} isLoading={false} isError={false} />,
      );
      expect(container.querySelector("[data-resumo-da-ligacao]")?.textContent).toBe(resumoLongo);
      unmount();
    }
  });

  it("depois da redação de LGPD (payload redigido), o resumo some", () => {
    const { container } = render(
      <LeadTimeline itens={[item({ redacted: true })]} chegouAoVivo={new Set()} isLoading={false} isError={false} />,
    );
    expect(container.querySelector("[data-resumo-da-ligacao]")).toBeNull();
  });
});
