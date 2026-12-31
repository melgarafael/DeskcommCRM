/**
 * A caixa "Cada evento desta agenda ocupa uma vaga" só tem efeito com uma agenda
 * Google ligada ao serviço (#6536). Sem agenda listada em "Agendas que bloqueiam
 * este serviço", ela aparece desabilitada com a frase que explica a condição —
 * e o valor já gravado continua no rascunho, sem se perder.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
const TIPO = "10000000-0000-4000-8000-000000000001";
const CAIXA = "Cada evento desta agenda ocupa uma vaga";
const EXPLICACAO = "Só vale com uma agenda Google ligada ao serviço.";

const AGENDA = {
  id: "20000000-0000-4000-8000-000000000001",
  name: "Agenda da equipe",
  account_email: "equipe@example.com",
  user_id: "30000000-0000-4000-8000-000000000001",
  available: true,
  can_read: true,
  can_write: true,
};

function serviceData({ usesSlot, comAgenda }: { usesSlot: boolean; comAgenda: boolean }) {
  return {
    service: {
      event_type_id: TIPO, name: "Serviço", slug: "s", is_active: false, service_enabled: true,
      booking_mode: "individual", service_timezone: "America/Sao_Paulo", duration_minutes: 60,
      slot_interval_minutes: 60, service_revision: 1, requires_confirmation: false,
      destination_calendar_id: null, service_publication_mode: "none", google_event_uses_slot: usesSlot,
      schedule: [], professionals: [], resources: [],
      calendar_sources: comAgenda ? [AGENDA.id] : [],
    },
    resources: [], calendars: comAgenda ? [AGENDA] : [], blocks: [], lugares_ligado: false, preview: null,
  };
}

async function abrirAbaGoogle(dados: ReturnType<typeof serviceData>) {
  AC.get.mockResolvedValue({ data: dados });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConfiguracaoDoServico typeId={TIPO} name="Serviço" pessoas={[]} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  fireEvent.click(screen.getByRole("tab", { name: "Google" }));
}

async function salvar() {
  AC.post.mockResolvedValue({ data: { future_reservations: 0 } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar programação" }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("opção por serviço — caixa de vaga só com agenda Google ligada", () => {
  it("sem agenda Google ligada fica desabilitada, traz a explicação e não muda no clique", async () => {
    await abrirAbaGoogle(serviceData({ usesSlot: false, comAgenda: false }));
    const caixa = screen.getByLabelText(CAIXA) as HTMLInputElement;
    expect(caixa.disabled).toBe(true);
    expect(screen.getByText(EXPLICACAO)).toBeTruthy();
    fireEvent.click(caixa);
    expect(caixa.checked).toBe(false);
    await salvar();
    expect(AC.post).toHaveBeenCalledWith(
      "/api/v1/agenda/servicos",
      expect.objectContaining({
        action: "configure",
        config: expect.objectContaining({ google_event_uses_slot: false }),
      }),
    );
  });

  it("com agenda Google ligada segue funcionando e salva true", async () => {
    await abrirAbaGoogle(serviceData({ usesSlot: false, comAgenda: true }));
    const caixa = screen.getByLabelText(CAIXA) as HTMLInputElement;
    expect(caixa.disabled).toBe(false);
    expect(screen.queryByText(EXPLICACAO)).toBeNull();
    fireEvent.click(caixa);
    expect(caixa.checked).toBe(true);
    await salvar();
    expect(AC.post).toHaveBeenCalledWith(
      "/api/v1/agenda/servicos",
      expect.objectContaining({
        action: "configure",
        config: expect.objectContaining({ google_event_uses_slot: true }),
      }),
    );
  });

  it("valor gravado antes não se perde quando o serviço está sem agenda ligada", async () => {
    await abrirAbaGoogle(serviceData({ usesSlot: true, comAgenda: false }));
    const caixa = screen.getByLabelText(CAIXA) as HTMLInputElement;
    expect(caixa.checked).toBe(true);
    expect(caixa.disabled).toBe(true);
    await salvar();
    expect(AC.post).toHaveBeenCalledWith(
      "/api/v1/agenda/servicos",
      expect.objectContaining({
        action: "configure",
        config: expect.objectContaining({ google_event_uses_slot: true }),
      }),
    );
  });
});
