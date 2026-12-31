import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { MetricsClient } from "./MetricsClient";

/**
 * #4918 — o ganho do agente de IA na TELA de desempenho.
 *
 * O que a tela precisa mostrar, e que antes não existia:
 *   * a coluna «Com agente de IA» ao lado de «Ganhos» — a parte do agente DENTRO
 *     dos ganhos do atendente, subset do total;
 *   * o quadro irmão «Performance por agente de IA» com o ganho de quem fechou
 *     sendo agente;
 *   * a linha «Sem atendente» com o que foi fechado sem dono nenhum — o número
 *     que antes desaparecia em silêncio.
 */

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));
vi.mock("@/hooks/metrics/useMetasDoMes", () => ({
  useMetasDoMes: () => ({ isLoading: true }),
}));
vi.mock("@/hooks/metrics/usePrevisaoFunil", () => ({
  usePrevisaoFunil: () => ({ isLoading: true }),
}));
vi.mock("@/hooks/team/useTeamMembers", () => ({
  useTeamMembers: () => ({ data: undefined }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const JANELA = { from: "2026-09-10T15:00:00.000Z", to: "2026-10-10T15:00:00.000Z" };

/** O payload comum aos painéis irmãos — o mesmo da tela vazia. */
function painelVazio() {
  return {
    data: {
      window: JANELA,
      owner_user_id: null,
      attendants: [],
      funnel: [],
      escopo: { demandas: 0, demandas_abertas: 0 },
      pares: [],
      regua: { abandono_horas: 72, default: 72 },
      total: 0,
      channels: [],
      com_anuncio: 0,
      sem_anuncio: 0,
      anuncios: [],
      porMotivo: [],
      porCategoria: [],
      porEtapa: [],
      porMoeda: [],
      baldes: [],
      truncado: false,
    },
  };
}

/** O payload de `attendants`, já com os campos da 9671. */
function desempenho() {
  return {
    data: {
      ...painelVazio().data,
      attendants: [
        {
          user_id: "atendente-a",
          won: 4,
          won_with_agent: 3,
          lost: 1,
          conversations_handled: 9,
          avg_first_response_seconds: 120,
          median_first_response_seconds: 90,
          calls_answered: 0,
          call_seconds: 0,
          name: "Ana",
        },
        {
          user_id: "atendente-b",
          won: 2,
          won_with_agent: 0,
          lost: 2,
          conversations_handled: 6,
          avg_first_response_seconds: null,
          median_first_response_seconds: null,
          calls_answered: 0,
          call_seconds: 0,
          name: "Bruno",
        },
      ],
      ai_agents: [{ agent_id: "agente-1", won: 3, lost: 1, name: "SDR de vendas" }],
      no_owner: { won: 2, lost: 4 },
    },
  };
}

function montarPainel(canCompare = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MetricsClient
        canCompare={canCompare}
        currentUserId="atendente-a"
        funis={[]}
        fuso="America/Sao_Paulo"
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.get).mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/v1/metrics/attendants") return desempenho() as never;
    return painelVazio() as never;
  });
});

it("mostra a parte do agente dentro dos ganhos do atendente, nunca acima do total", async () => {
  montarPainel();

  // A coluna existe, e a tela declara de quem é o número.
  await waitFor(() => expect(screen.getAllByText("Com agente de IA").length).toBeGreaterThan(0));

  // A linha da Ana: 4 ganhos no total, 3 deles com o agente de IA na conversa.
  const linhaDaAna = screen.getByText("Ana").closest("tr");
  expect(linhaDaAna).toBeTruthy();
  const celula = (rotulo: string) =>
    linhaDaAna?.querySelector(`[data-rotulo="${rotulo}"]`)?.textContent ?? null;
  expect(celula("Ganhos")).toContain("4");
  expect(celula("Com agente de IA")).toContain("3");
  // A parte do agente é SUBSET do total — nunca um pote paralelo que o estoura.
  expect(Number(celula("Com agente de IA"))).toBeLessThanOrEqual(Number(celula("Ganhos")));

  // O Bruno fechou 2 sem o agente: a coluna diz 0, não herda o número da Ana.
  const linhaDoBruno = screen.getByText("Bruno").closest("tr");
  expect(linhaDoBruno?.querySelector('[data-rotulo="Com agente de IA"]')?.textContent).toContain(
    "0",
  );
});

it("o quadro irmão «Performance por agente de IA» traz o ganho de quem fechou sendo agente", async () => {
  montarPainel();

  await waitFor(() => expect(screen.getByText("Performance por agente de IA")).toBeTruthy());
  // O nome do agente vem da rota (ai_agents.name).
  expect(screen.getByText("SDR de vendas")).toBeTruthy();
});

it("o que foi fechado SEM dono nenhum aparece como linha declarada, em vez de sumir", async () => {
  montarPainel();

  await waitFor(() => expect(screen.getByTestId("linha-sem-atendente")).toBeTruthy());
  const linha = screen.getByTestId("linha-sem-atendente");
  expect(linha.textContent).toContain("Sem atendente");
  // 2 ganhos e 4 perdidos sem dono — os números do balde declarado.
  expect(linha.textContent).toContain("2");
  expect(linha.textContent).toContain("4");
});

it("na visão do atendente (sem canCompare), «Sua performance» é só a linha dele — sem os blocos da organização", async () => {
  // Sem `canCompare` a rota não recebe `owner` e a função do banco devolve
  // `ai_agents` e `no_owner` da ORGANIZAÇÃO. A tela não pode apresentá-los
  // como «sua performance».
  vi.mocked(apiClient.get).mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname !== "/api/v1/metrics/attendants") return painelVazio() as never;
    const completo = desempenho();
    return {
      data: { ...completo.data, attendants: completo.data.attendants.slice(0, 1) },
    } as never;
  });
  montarPainel(false);

  await waitFor(() => expect(screen.getByText("Sua performance")).toBeTruthy());
  const linhaDaAna = screen.getByText("Ana").closest("tr");
  expect(linhaDaAna?.querySelector('[data-rotulo="Ganhos"]')?.textContent).toContain("4");
  expect(screen.queryByTestId("linha-sem-atendente")).toBeNull();
  expect(screen.queryByText("Sem atendente")).toBeNull();
  expect(screen.queryByText("Performance por agente de IA")).toBeNull();
  expect(screen.queryByText("SDR de vendas")).toBeNull();
});
