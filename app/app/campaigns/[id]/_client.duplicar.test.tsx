/**
 * Testes de tela do feedback ao duplicar campanha (#7272).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DetalheDaCampanha } from "./_client";

const mocks = vi.hoisted(() => ({
  status: "ready" as string,
  push: vi.fn(),
  toastSuccess: vi.fn(),
  respostaDaDuplicacao: { data: { id: "copia-123" } } as { data?: Record<string, unknown> },
  mutate: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({
    data: {
      id: "c1",
      name: "Campanha de Teste",
      status: mocks.status,
      channel_session_id: "sessao-1",
      channel_session_ids: [],
      snapshot_total: 10,
      snapshot_eligible: 10,
      snapshot_excluded: 0,
      scheduled_at: null,
      started_at: null,
      completed_at: null,
      cancelled_at: null,
      created_at: "2026-12-20T10:00:00.000Z",
      created_by: null,
      message_mode: "text",
      description: null,
      message_body: "Olá {{nome}}",
      email_subject: null,
      base_legal: "consent",
      lia_ref: null,
      audience_filter: {},
      content_version: 1,
      prepared_at: null,
      paused_at: null,
      failure_code: null,
      failure_detail: null,
      intervalo_segundos: null,
      janela_inicio_hora: null,
      janela_fim_hora: null,
      teto_diario: null,
      teto_horario: null,
      modo_de_teste: null,
    },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useMetricasDaCampanha: () => ({ data: undefined, isError: false, refetch: vi.fn() }),
  useDestinatarios: () => ({ data: { pages: [] }, isLoading: false, hasNextPage: false }),
  useAcaoDeCampanha: () => ({
    mutate: (
      entrada: { acao: string; corpo?: Record<string, unknown> },
      opcoes?: { onSuccess?: (resposta: { data?: Record<string, unknown> }) => void },
    ) => {
      mocks.mutate(entrada, opcoes);
      if (entrada.acao === "duplicar") {
        opcoes?.onSuccess?.(mocks.respostaDaDuplicacao);
      }
    },
    isPending: false,
  }),
  useEditarCampanha: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({
    data: [{ id: "sessao-1", display_name: "WhatsApp Principal" }],
    isLoading: false,
  }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/hooks/contacts/useContactList", () => ({
  useContactList: () => ({ data: { pages: [] }, isLoading: false }),
}));

afterEach(() => {
  mocks.status = "ready";
  mocks.respostaDaDuplicacao = { data: { id: "copia-123" } };
  mocks.push.mockClear();
  mocks.toastSuccess.mockClear();
  mocks.mutate.mockClear();
});

describe("Feedback ao duplicar campanha", () => {
  it("exibe toast com botão Abrir cópia e navega para a cópia ao clicar nele", () => {
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Duplicar" }));

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).toHaveBeenCalledWith(
      { acao: "duplicar" },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Campanha duplicada.", {
      action: {
        label: "Abrir cópia",
        onClick: expect.any(Function),
      },
    });
    expect(mocks.push).not.toHaveBeenCalled();

    const opcoes = mocks.toastSuccess.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };
    opcoes.action.onClick();
    expect(mocks.push).toHaveBeenCalledWith("/app/campaigns/copia-123");
  });

  it("exibe toast sem botão quando a resposta não traz data.id", () => {
    mocks.respostaDaDuplicacao = { data: {} };
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Duplicar" }));

    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Campanha duplicada.", undefined);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("não exibe toast nem redireciona em outras ações diretas como Pausar", () => {
    mocks.status = "running";
    render(<DetalheDaCampanha id="c1" />);

    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));

    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    expect(mocks.mutate).toHaveBeenCalledWith({ acao: "pausar" }, undefined);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
