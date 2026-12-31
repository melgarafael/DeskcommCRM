/**
 * Criar ou retirar um bloqueio do serviço invalida a faixa da grade da Agenda.
 *
 * Sem isto, quem bloqueia em Configurações › Agendamentos e volta à /app/agenda
 * pelo menu vê a grade velha até o `staleTime` (30 s) vencer: a navegação no
 * cliente reaproveita o cache de `useBloqueiosDaGrade`. Medido na prova de tela
 * do #6118 (≥39 s com a faixa errada; só recarregar resolvia).
 *
 * A régua é o ESTADO da consulta da grade no cache, não a forma da chamada: o
 * teste semeia a chave que `useBloqueiosDaGrade` usa e confere que ela ficou
 * invalidada — e que a conferência do alcance (`block_preview`), que não grava
 * nada, NÃO invalida.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ConfiguracaoDoServico } from "@/components/agenda/ConfiguracaoDoServico";
import { apiClient } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const AC = vi.mocked(apiClient);

// A chave de `hooks/agenda/useBloqueiosDaGrade.ts`, com um recorte qualquer.
const CHAVE_DA_GRADE = ["agenda", "servicos", "bloqueios", "2026-11-01T03:00:00.000Z", "2026-11-08T03:00:00.000Z"];

const BLOQUEIO = {
  id: "b-1", scope_kind: "service", event_type_id: "t-1", owner_user_id: null, resource_id: null,
  starts_at: "2026-11-05T13:00:00.000Z", ends_at: "2026-11-05T14:00:00.000Z", reason: "Manutenção", revision: 1,
};

function dadosDoServico(blocks: unknown[]) {
  return {
    service: {
      event_type_id: "t-1", name: "Laser CO2", slug: "laser", is_active: true, service_enabled: true,
      booking_mode: "individual", service_timezone: "America/Sao_Paulo", duration_minutes: 60,
      slot_interval_minutes: 60, service_revision: 1, requires_confirmation: false,
      destination_calendar_id: null, service_publication_mode: "none", schedule: [],
      professionals: [], resources: [], calendar_sources: [],
    },
    resources: [], calendars: [], blocks, lugares_ligado: false, preview: null,
  };
}

async function montar(blocks: unknown[]) {
  AC.get.mockResolvedValue({ data: dadosDoServico(blocks) });
  const qc = new QueryClient();
  qc.setQueryData(CHAVE_DA_GRADE, []);
  render(
    <QueryClientProvider client={qc}>
      <ConfiguracaoDoServico typeId="t-1" name="Laser CO2" pessoas={[]} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("tab", { name: "Bloqueios" }));
  return qc;
}

const invalidada = (qc: QueryClient) => qc.getQueryState(CHAVE_DA_GRADE)?.isInvalidated;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ConfiguracaoDoServico — bloqueio muda a grade sem recarregar", () => {
  it("aplicar um bloqueio invalida a faixa da grade; só conferir o alcance não", async () => {
    const qc = await montar([]);
    AC.post.mockResolvedValue({ data: { existing_reservations_preserved: 0 } });

    const form = screen.getByText("Bloquear novas reservas").closest("form")!;
    fireEvent.change(form.querySelector('input[name="block_start"]')!, { target: { value: "2026-11-05T10:00" } });
    fireEvent.change(form.querySelector('input[name="block_end"]')!, { target: { value: "2026-11-05T11:00" } });
    fireEvent.change(form.querySelector('input[name="block_reason"]')!, { target: { value: "Manutenção" } });

    fireEvent.submit(form);
    await screen.findByText(/Reservas existentes neste alcance:/);
    expect(AC.post).toHaveBeenLastCalledWith("/api/v1/agenda/servicos", expect.objectContaining({ action: "block_preview" }));
    expect(invalidada(qc)).toBe(false);

    await act(async () => { fireEvent.submit(form); });
    expect(AC.post).toHaveBeenLastCalledWith("/api/v1/agenda/servicos", expect.objectContaining({ action: "block" }));
    await waitFor(() => expect(invalidada(qc)).toBe(true));
  });

  it("retirar um bloqueio invalida a faixa da grade", async () => {
    const qc = await montar([BLOQUEIO]);
    AC.post.mockResolvedValue({ data: {} });
    expect(invalidada(qc)).toBe(false);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retirar bloqueio" })); });
    expect(AC.post).toHaveBeenCalledWith("/api/v1/agenda/servicos", expect.objectContaining({ action: "unblock" }));
    await waitFor(() => expect(invalidada(qc)).toBe(true));
  });
});
