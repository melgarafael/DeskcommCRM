/**
 * #6019 — o botão «Duplicar» no cartão da automação.
 *
 * O que estes casos trancam:
 *
 *   1. o botão existe AO LADO do lápis (mesmo bloco de ações do cartão) e o
 *      nome acessível diz o que ele faz;
 *   2. clicar CHAMA a rota `POST /api/v1/automation-rules/{id}/duplicate` — o
 *      caminho é o que o backend resolve, e um botão que chamasse o PATCH
 *      "parecido" pareceria funcionar e não clonaria nada;
 *   3. a cópia devolvida ABRE NO EDITOR, e não uma lista para o usuário caçar;
 *   4. a recusa da rota (422 nomeado) é VISÍVEL — sai pelo `showApiError` que o
 *      hook já usa — e o editor NÃO abre.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const toastFalso = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: toastFalso }));

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

/**
 * O editor de verdade puxa funis, fontes e capacidades — o que este teste mede
 * é a LIGAÇÃO do cartão com a rota e com o editor. A peça falsa devolve o que
 * recebeu, para o caso poder afirmar que a CÓPIA é o que abre.
 */
vi.mock("./RuleEditor", async () => {
  const React = await import("react");
  return {
    RuleEditor: ({ open, rule }: { open: boolean; rule: { id: string; name: string } | null }) =>
      open
        ? React.createElement("div", { "data-testid": "editor-aberto" }, rule?.name ?? "")
        : null,
  };
});

import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { RulesTab } from "./RulesTab";

const REGRA = {
  id: "99999999-9999-4999-8999-999999999999",
  organization_id: "22222222-2222-4222-8222-222222222222",
  name: "Boas-vindas do site",
  trigger_event: "lead.created",
  conditions: [],
  actions: [{ type: "send_whatsapp", config: {} }],
  trigger_config: {},
  is_active: true,
  last_run_at: null,
  run_count: 7,
  created_at: "2025-12-01T00:00:00Z",
  updated_at: "2025-12-01T00:00:00Z",
  last_change_actor_kind: null,
  last_change_at: null,
};

const COPIA = {
  ...REGRA,
  id: "novo-1",
  name: "Boas-vindas do site (cópia)",
  is_active: false,
  run_count: 0,
};

function montar() {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [REGRA] } as never);
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <IdiomaProvider locale="pt-BR">
        <RulesTab />
      </IdiomaProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("cartão da automação — botão «Duplicar» (#6019)", () => {
  it("o botão fica ao lado do lápis, no mesmo bloco de ações do cartão", async () => {
    montar();

    const lapis = await screen.findByRole("button", { name: "Editar automação" });
    const bloco = lapis.parentElement as HTMLElement;

    expect(within(bloco).getByRole("button", { name: "Duplicar automação" })).toBeInTheDocument();
  });

  it("clicar chama a rota de duplicar e abre a CÓPIA no editor", async () => {
    vi.mocked(apiClient.post).mockResolvedValue({ data: COPIA } as never);
    montar();

    fireEvent.click(await screen.findByRole("button", { name: "Duplicar automação" }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith(
        `/api/v1/automation-rules/${REGRA.id}/duplicate`,
        undefined,
      );
    });
    const editor = await screen.findByTestId("editor-aberto");
    expect(editor).toHaveTextContent("Boas-vindas do site (cópia)");
    expect(toastFalso.success).toHaveBeenCalledWith(
      "Automação duplicada — a cópia nasceu pausada.",
    );
  });

  it("a recusa da rota fica VISÍVEL (showApiError) e o editor NÃO abre", async () => {
    vi.mocked(apiClient.post).mockRejectedValue(new Error("422 invalid_request"));
    montar();

    fireEvent.click(await screen.findByRole("button", { name: "Duplicar automação" }));

    await waitFor(() => expect(showApiError).toHaveBeenCalled());
    expect(screen.queryByTestId("editor-aberto")).not.toBeInTheDocument();
    expect(toastFalso.success).not.toHaveBeenCalled();
  });
});

describe("cartão da automação — dica ao passar o mouse (#7030)", () => {
  it("os quatro ícones do cartão têm `title` igual ao `aria-label`", async () => {
    montar();

    const designer = await screen.findByRole("link", { name: "Abrir no designer" });
    const botoes = ["Editar automação", "Duplicar automação", "Excluir automação"].map((nome) =>
      screen.getByRole("button", { name: nome }),
    );

    for (const alvo of [designer, ...botoes]) {
      expect(alvo.getAttribute("title")).toBe(alvo.getAttribute("aria-label"));
    }
  });
});
