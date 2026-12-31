import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cursoresPedidos: [] as Array<string | null | undefined>,
  falharCursor: null as string | null,
}));

// Três páginas: a mais recente (sem cursor), "c2" e "c3", a última.
const PAGINAS: Record<string, { ids: string[]; proximo: string | null }> = {
  inicio: { ids: ["run-1"], proximo: "c2" },
  c2: { ids: ["run-2"], proximo: "c3" },
  c3: { ids: ["run-3"], proximo: null },
};

vi.mock("@/hooks/ai/useAgentRuns", () => ({
  useAgentRuns: (_agentId: string, opts: { cursor?: string | null }) => {
    mocks.cursoresPedidos.push(opts.cursor);
    const pagina = PAGINAS[opts.cursor ?? "inicio"]!;
    return {
      isLoading: false,
      isFetching: false,
      error: opts.cursor === mocks.falharCursor && opts.cursor !== null ? new Error("falhou") : null,
      refetch: vi.fn(),
      data: {
        data: pagina.ids.map((id) => ({
          id,
          status: "completed",
          is_dry_run: false,
          tokens_in: 1,
          tokens_out: 1,
          cost_usd_cents: 1,
          latency_ms: 10,
          steps_count: 1,
          created_at: "2026-12-08T10:00:00Z",
        })),
        meta: { cursor: pagina.proximo, has_more: pagina.proximo !== null },
      },
    };
  },
}));
vi.mock("./RunDetailDrawer", () => ({ RunDetailDrawer: () => null }));

import { RunsTable } from "./RunsTable";

beforeEach(() => {
  mocks.cursoresPedidos = [];
  mocks.falharCursor = null;
});

it("permite voltar quando uma página antiga falha", () => {
  mocks.falharCursor = "c2";
  render(<RunsTable agentId="agente" active />);
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByText("Erro ao carregar execuções.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(ultimoCursor()).toBeNull();
});
afterEach(cleanup);

const ultimoCursor = () => mocks.cursoresPedidos[mocks.cursoresPedidos.length - 1];

it("navega para execuções antigas pelo cursor da rota e volta sem perder o caminho", () => {
  render(<RunsTable agentId="agente" active />);
  expect(ultimoCursor()).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimoCursor()).toBe("c2");
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(ultimoCursor()).toBe("c3");
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(ultimoCursor()).toBe("c2");
  fireEvent.click(screen.getByRole("button", { name: "Primeira página" }));
  expect(ultimoCursor()).toBeNull();
});

it("sem execuções antigas, não mostra navegação", () => {
  PAGINAS.inicio = { ids: ["run-1"], proximo: null };
  render(<RunsTable agentId="agente" active />);
  expect(screen.queryByRole("navigation", { name: "Paginação" })).not.toBeInTheDocument();
  PAGINAS.inicio = { ids: ["run-1"], proximo: "c2" };
});
