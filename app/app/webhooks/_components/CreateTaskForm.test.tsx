/**
 * A opção `anexar_a_pendente` da ação «Criar tarefa» tem superfície: a chave
 * aparece na tela, desligada por padrão, e ligar/desligar chega à config da
 * regra sem perder o título, o prazo, o responsável e a prioridade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ActionConfigForm } from "./ActionConfigForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })) },
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { modulos_ligados: [] } }),
}));

const CONFIG = {
  titulo: "Ligar",
  vence_em_dias: 1,
  atribuir_a: "dono_do_lead" as const,
  prioridade: "medium",
};

function montar(config: typeof CONFIG & { anexar_a_pendente?: boolean } = CONFIG) {
  const onChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ActionConfigForm action={{ type: "create_task", config }} onChange={onChange} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe("ação «Criar tarefa» — anexar à pendente do mesmo negócio", () => {
  it("⭐ desligada por padrão; ligar grava anexar_a_pendente e mantém o resto da config", () => {
    const onChange = montar();
    expect(screen.getByText("Anexar à tarefa pendente do mesmo negócio")).toBeInTheDocument();
    const chave = screen.getByRole("switch");
    expect(chave).toHaveAttribute("aria-checked", "false");

    fireEvent.click(chave);
    expect(onChange).toHaveBeenLastCalledWith({
      type: "create_task",
      config: { ...CONFIG, anexar_a_pendente: true },
    });
  });

  it("desligar tira a chave da config, em vez de gravar false", () => {
    const onChange = montar({ ...CONFIG, anexar_a_pendente: true });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenLastCalledWith({
      type: "create_task",
      config: { ...CONFIG, anexar_a_pendente: undefined },
    });
  });
});
