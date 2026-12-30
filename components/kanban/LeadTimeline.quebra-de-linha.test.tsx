/**
 * A anotação do negócio guarda a quebra de linha de quem escreveu.
 *
 * O texto livre ia para um parágrafo sem `whitespace-pre-wrap`, então "linha 1
 * \n linha 2" aparecia corrido. Só a anotação (`note`) é texto livre; os outros
 * motivos são rótulos curtos e continuam numa linha.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LeadTimeline } from "./LeadTimeline";
import type { TimelineItemView } from "@/lib/types/contacts";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));

function item(parcial: Partial<TimelineItemView>): TimelineItemView {
  return {
    id: "i-1",
    organization_id: "org",
    lead_id: "lead",
    contact_id: null,
    source_module: "crm",
    source_id: null,
    type: "note",
    payload: {},
    metadata: {},
    performed_at: "2026-12-29T14:00:00.000Z",
    performed_by_user_id: null,
    actor_kind: "user",
    reason: null,
    ...parcial,
  };
}

describe("quebra de linha na linha do tempo do negócio", () => {
  it("preserva a quebra de uma anotação", () => {
    const { container } = render(
      <LeadTimeline
        itens={[item({ reason: "linha 1\nlinha 2" })]}
        chegouAoVivo={new Set()}
        isLoading={false}
        isError={false}
      />,
    );

    const texto = container.querySelector("p.whitespace-pre-wrap");
    expect(texto?.textContent).toBe("linha 1\nlinha 2");
    expect(texto?.className).toContain("whitespace-pre-wrap");
  });

  it("não trata o motivo de outra atividade como texto livre", () => {
    render(
      <LeadTimeline
        itens={[item({ id: "i-2", type: "stage_changed", reason: "mudou de etapa" })]}
        chegouAoVivo={new Set()}
        isLoading={false}
        isError={false}
      />,
    );

    const motivo = screen.getByText("mudou de etapa");
    expect(motivo.className).not.toContain("whitespace-pre-wrap");
  });
});
