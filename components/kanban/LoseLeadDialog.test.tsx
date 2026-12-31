import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LoseLeadDialog } from "@/components/kanban/LoseLeadDialog";

const mutateAsyncMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useLoseLead: () => ({ isPending: false, mutateAsync: mutateAsyncMock }),
}));
vi.mock("@/hooks/kanban/useMotivosDePerdaDoFunil", () => ({
  useMotivosDePerdaDoFunil: () => [],
}));

describe("LoseLeadDialog", () => {
  it("expõe a lista de motivos como radiogroup com o nome acessível Motivo", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();

    render(
      <LoseLeadDialog
        open
        onOpenChange={vi.fn()}
        pipelineId="pipeline-1"
        leadLabel="Empresa Exemplo"
        motivos={["Preço alto", "Sem orçamento"]}
        onConfirm={onConfirm}
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Motivo" });
    const precoRadio = screen.getByRole("radio", { name: "Preço alto" });
    expect(group.contains(precoRadio)).toBe(true);

    await user.click(precoRadio);
    await user.click(screen.getByRole("button", { name: "Confirmar" }));

    expect(onConfirm).toHaveBeenCalledWith("Preço alto");
  });

  it("também expõe o radiogroup Motivo quando o funil usa os motivos padrão", () => {
    render(
      <LoseLeadDialog
        open
        onOpenChange={vi.fn()}
        pipelineId="pipeline-2"
        onConfirm={vi.fn()}
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "Motivo" });
    expect(group.querySelectorAll('input[type="radio"]').length).toBeGreaterThan(0);
  });
});
