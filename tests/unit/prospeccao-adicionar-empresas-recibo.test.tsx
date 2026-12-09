/**
 * #4359, item 2 — o RECIBO de "Adicionar empresas" (achados da prova de tela do #5730).
 *
 * Dois defeitos medidos pela tela, os dois aqui por componente real:
 * - o recibo era o aviso do topo da página: depois do envio ele ficava fora da vista
 *   (−1124 px em 1280, −2914 px em 375). Agora ele mora no cartão da campanha, onde o
 *   formulário estava;
 * - com 0 empresas novas o recibo ainda mandava "Retome a campanha", sem nada a enfileirar.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

import { ProspectingClient } from "@/app/app/prospecting/_client";

const CAMPANHA = "11111111-1111-4111-8111-111111111111";
const AGENT = "55555555-5555-4555-8555-555555555555";
const CHANNEL = "22222222-2222-4222-8222-222222222222";

const FIXTURE = {
  configured: true,
  campaigns: [
    {
      id: CAMPANHA,
      search: { niche: "mercado", location: "São Paulo" },
      name: "Mercados — zona sul",
      status: "paused",
      search_status: "succeeded",
      error: null,
      config: {
        agent_id: AGENT,
        channel_session_id: CHANNEL,
        pipeline_id: "33333333-3333-4333-8333-333333333333",
        stage_id: "44444444-4444-4444-8444-444444444444",
        qualified_stage_id: "44444444-4444-4444-8444-444444444445",
        instruction: "Oferecer uma avaliação comercial.",
        qualification: "Confirmou a necessidade e quer conversar.",
        daily_limit: 10,
        interval_minutes: 15,
        legal_basis_ref: "Avaliação real registrada pelo operador",
        ofertas: ["site"],
        funnel_entry: "on_send",
      },
      result_count: 2,
      skipped_count: 0,
      cost_usd: null,
      next_send_at: null,
      channel_session_id: CHANNEL,
      pausada_pela_janela: false,
    },
  ],
  candidates: [],
  agents: [{ id: AGENT, name: "Agente existente" }],
  personalizacao: {
    vendedor_nome: "",
    vendedor_apresentacao: "",
    vendedor_diferencial: "",
    vocabulario: {},
  },
  channels: [{ id: CHANNEL, display_name: "Comercial", phone_number: null, status: "WORKING" }],
  stages: [],
  organization_locale: "pt-BR",
};

function respostaDaAdicao(inseridos: number, total_recusadas: number) {
  const fetchFalso = vi.fn(async () =>
    new Response(
      JSON.stringify({ data: { campaign_id: CAMPANHA, inseridos, total_recusadas } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  vi.stubGlobal("fetch", fetchFalso);
  return fetchFalso;
}

async function adicionarPelaTela() {
  api.get.mockImplementation(async () => ({ data: FIXTURE }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <IdiomaProvider locale="pt-BR">
      <QueryClientProvider client={client}>
        <ProspectingClient />
      </QueryClientProvider>
    </IdiomaProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /Mercados — zona sul/ }));
  const botao = await screen.findByRole("button", { name: "Adicionar empresas" });
  fireEvent.click(botao);
  const arquivo = new File(["nome;telefone\nMercado Tres;11987655753\n"], "lista.csv", {
    type: "text/csv",
  });
  fireEvent.change(screen.getByLabelText("Arquivo da planilha"), { target: { files: [arquivo] } });
  fireEvent.click(screen.getByRole("button", { name: "Adicionar à campanha" }));
  return botao;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockResolvedValue({ data: {} });
  api.patch.mockResolvedValue({ data: {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("o recibo de Adicionar empresas", () => {
  it("aparece DENTRO do cartão da campanha, com quantas entraram e quantas ficaram de fora", async () => {
    const fetchFalso = respostaDaAdicao(1, 2);
    const botao = await adicionarPelaTela();
    const recibo = await screen.findByText(
      "1 empresas entraram nesta campanha. 2 ficaram de fora. Retome a campanha para que elas entrem na fila.",
    );
    expect(fetchFalso).toHaveBeenCalledWith("/api/v1/prospecting/adicionar", expect.anything());
    expect(recibo).toHaveAttribute("role", "status");
    // O mesmo cartão do botão: não o aviso do topo da página, que fica fora da vista.
    const cartao = botao.closest(".\\@container");
    expect(cartao).not.toBeNull();
    expect(cartao).toContainElement(recibo);
  });

  it("com 0 empresas novas, não pede para retomar: não há nada a pôr na fila", async () => {
    respostaDaAdicao(0, 1);
    await adicionarPelaTela();
    const recibo = await screen.findByText(/^0 empresas entraram nesta campanha\./);
    expect(recibo.textContent).toBe("0 empresas entraram nesta campanha. 1 ficaram de fora.");
    expect(screen.queryByText(/Retome a campanha para que elas entrem na fila/)).toBeNull();
  });
});
