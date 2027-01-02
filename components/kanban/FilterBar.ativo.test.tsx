import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useUser: () => ({ id: "u-1" }) }));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));

import { FilterBar } from "./FilterBar";

/**
 * O FILTRO COM VALOR ESCOLHIDO SE VÊ: o gatilho leva `data-ativo="true"`, e o que está em
 * "Todos" não leva atributo nenhum.
 */
function gatilho(nome: RegExp) {
  return screen.getByRole("button", { name: nome });
}

describe("FilterBar: gatilho ativo", () => {
  it("sem filtro nenhum, nenhum gatilho é ativo", () => {
    render(<FilterBar filters={{ status: "all" }} onChange={() => {}} leads={[]} />);
    for (const nome of [/^Responsável:/, /^Status:/]) {
      expect(gatilho(nome).hasAttribute("data-ativo")).toBe(false);
    }
  });

  it("'Todos' explícito do responsável e do status não conta como filtro", () => {
    render(<FilterBar filters={{ owner: "any", status: "all" }} onChange={() => {}} leads={[]} />);
    expect(gatilho(/^Responsável:/).hasAttribute("data-ativo")).toBe(false);
    expect(gatilho(/^Status:/).hasAttribute("data-ativo")).toBe(false);
  });

  it("responsável escolhido acende o gatilho do responsável e só ele", () => {
    render(<FilterBar filters={{ owner: "u-1", status: "all" }} onChange={() => {}} leads={[]} />);
    expect(gatilho(/^Responsável:/).getAttribute("data-ativo")).toBe("true");
    expect(gatilho(/^Status:/).hasAttribute("data-ativo")).toBe(false);
  });

  it("'Sem responsável' também é um filtro escolhido", () => {
    render(<FilterBar filters={{ owner: "unassigned", status: "all" }} onChange={() => {}} leads={[]} />);
    expect(gatilho(/^Responsável:/).getAttribute("data-ativo")).toBe("true");
  });

  it("status diferente de 'Todos' acende o gatilho do status", () => {
    render(<FilterBar filters={{ status: "open" }} onChange={() => {}} leads={[]} />);
    expect(gatilho(/^Status:/).getAttribute("data-ativo")).toBe("true");
    expect(gatilho(/^Responsável:/).hasAttribute("data-ativo")).toBe(false);
  });

  it("sem quadro carregado (aba Lista), oferece etiquetas extras e motivos/categorias configurados", () => {
    render(
      <FilterBar
        filters={{ status: "lost" }}
        onChange={() => {}}
        leads={[]}
        settings={{
          lost_reasons: [{ label: "Sem orçamento", categoria: "Cliente" }],
        }}
        tagsExtras={["vip", "solar"]}
        semQuadro
      />,
    );

    expect(gatilho(/^Tag:/)).not.toBeDisabled();
    expect(gatilho(/^Motivo:/)).toBeInTheDocument();
    expect(gatilho(/^Categoria:/)).toBeInTheDocument();
  });
});
