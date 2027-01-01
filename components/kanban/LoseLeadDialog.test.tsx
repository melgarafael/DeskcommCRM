import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoseLeadDialog } from "@/components/kanban/LoseLeadDialog";

const mutateAsyncMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useLoseLead: () => ({ isPending: false, mutateAsync: mutateAsyncMock }),
}));
vi.mock("@/hooks/kanban/useMotivosDePerdaDoFunil", () => ({
  useMotivosDePerdaDoFunil: () => [],
}));

describe("LoseLeadDialog no celular", () => {
  // Abaixo de `sm` o diálogo mostra a lista; a partir dali, botões (#6432).
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (consulta: string) => ({
      matches: consulta === "(width < 40rem)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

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

describe("LoseLeadDialog no computador", () => {
  it("expõe os botões de motivo num grupo com o nome acessível Motivo", () => {
    render(
      <LoseLeadDialog
        open
        onOpenChange={vi.fn()}
        pipelineId="pipeline-3"
        motivos={["Preço alto", "Sem orçamento"]}
        onConfirm={vi.fn()}
      />,
    );

    const grupo = screen.getByRole("group", { name: "Motivo" });
    expect(grupo.contains(screen.getByRole("button", { name: "Preço alto" }))).toBe(true);
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });
});
