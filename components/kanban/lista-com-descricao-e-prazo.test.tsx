/**
 * #5825 — DUAS COLUNAS NOVAS NA LISTA do funil: Descrição e Fechamento previsto,
 * entre Etapa e Valor.
 *
 * A Lista é a leitura de página do mesmo funil: hoje ela mostra Negócio, Etapa,
 * Valor e Última atividade. O gestor precisa do assunto e do prazo sem abrir o
 * card — as duas colunas entram na posição pedida, e negócio sem descrição ou sem
 * data continua com a linha de hoje (célula vazia, sem placeholder inventado).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

import { ListaDoFunil } from "./ListaDoFunil";
import type { Pipeline, Stage } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

vi.mock("@/hooks/kanban/useLeadsPaginados", () => ({
  LEADS_POR_PAGINA: 50,
  useLeadsPaginados: (...args: unknown[]) => useLeadsPaginados(...args),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({
  useAssignableMembers: () => ({ data: [] }),
}));
vi.mock("./LeadDossier", () => ({ LeadDossier: () => null }));

const { useLeadsPaginados } = vi.hoisted(() => ({ useLeadsPaginados: vi.fn() }));

const FUNIL = { id: "p-1", name: "Vendas", vocabulary: null, settings: {} } as unknown as Pipeline;
const ETAPAS = [
  { id: "e-1", name: "Prospecção", position: 0, is_won: false, is_lost: false },
] as unknown as Stage[];

const COM_DADOS = {
  id: "l-1",
  title: "Negócio A",
  stage_id: "e-1",
  description: "descrição teste",
  expected_close_date: "2026-12-08",
  value_cents: 100,
  currency: "BRL",
  last_activity_at: null,
} as unknown as Lead;

const SEM_DADOS = {
  id: "l-2",
  title: "Negócio B",
  stage_id: "e-1",
  description: null,
  expected_close_date: null,
  value_cents: null,
  currency: null,
  last_activity_at: null,
} as unknown as Lead;

function montar(leads: Lead[]) {
  useLeadsPaginados.mockReturnValue({
    data: { leads, page: 1, perPage: 50, hasMore: false },
    isLoading: false,
    error: null,
  });
  return render(<ListaDoFunil pipelineId="p-1" pipeline={FUNIL} stages={ETAPAS} filtros={{}} />);
}

beforeEach(() => {
  useLeadsPaginados.mockReset();
});

describe("#5825 · a Lista mostra descrição e fechamento previsto", () => {
  it("⭐ as duas colunas entram ENTRE Etapa e Valor, nesta ordem", () => {
    montar([COM_DADOS]);

    const cabecalhos = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(cabecalhos).toEqual([
      "Negócio",
      "Etapa",
      "Descrição",
      "Fechamento previsto",
      "Valor",
      "Última atividade",
    ]);
  });

  it("⭐ a linha escreve a descrição e a data no formato do repo", () => {
    montar([COM_DADOS]);

    const linha = screen.getByTestId("lista-negocio-l-1");
    expect(within(linha).getByTestId("lista-descricao")).toHaveTextContent("descrição teste");
    // dd/mm/aaaa — a mesma régua da coluna de última atividade.
    expect(within(linha).getByTestId("lista-fechamento")).toHaveTextContent("08/12/2026");
  });

  it("descrição longa é cortada, com o texto inteiro no title", () => {
    const longa = "Cliente pediu desconto na implantação e quer o contrato em 12 meses, ".repeat(3);
    montar([{ ...COM_DADOS, description: longa } as Lead]);

    const celula = screen.getByTestId("lista-descricao");
    const texto = celula.querySelector("span") as HTMLElement;
    expect(texto).toHaveTextContent(longa.trim());
    // O corte mora no TEXTO (o `<td>` é a coluna): `line-clamp-2` é o que o
    // navegador aplica, e o jsdom não faz layout para medir altura.
    expect(texto.className).toContain("line-clamp-2");
    expect(texto).toHaveAttribute("title", longa);
  });

  it("⭐ SEM descrição e SEM data: as células ficam vazias, nada inventado", () => {
    montar([SEM_DADOS]);

    const linha = screen.getByTestId("lista-negocio-l-2");
    expect(within(linha).getByTestId("lista-descricao")).toHaveTextContent("");
    expect(within(linha).getByTestId("lista-fechamento")).toHaveTextContent("");
    // A linha de hoje continua inteira: título, etapa e valor.
    expect(within(linha).getByText("Negócio B")).toBeInTheDocument();
    expect(within(linha).getByText("Prospecção")).toBeInTheDocument();
  });

  it("data ilegível não é inventada: a célula fica vazia", () => {
    montar([{ ...COM_DADOS, expected_close_date: "sem-data" } as Lead]);

    expect(screen.getByTestId("lista-fechamento")).toHaveTextContent("");
  });
});
