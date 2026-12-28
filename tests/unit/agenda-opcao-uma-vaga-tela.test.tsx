/**
 * A opção "Cada evento desta agenda ocupa uma vaga" fica na aba Google do serviço
 * e viaja no mesmo contrato de configuração que o núcleo grava.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ConfiguracaoDoServico } from "@/components/agenda/ConfiguracaoDoServico";
import { apiClient } from "@/lib/api/client";

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const AC = vi.mocked(apiClient);
const queryClient = new QueryClient();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TIPO = "10000000-0000-4000-8000-000000000001";
// A caixa só fica habilitada com uma agenda Google ligada ao serviço (#6536).
const AGENDA = {
  id: "20000000-0000-4000-8000-000000000001", name: "Agenda da equipe", account_email: "equipe@example.com",
  user_id: "30000000-0000-4000-8000-000000000001", available: true, can_read: true, can_write: true,
};

function serviceData(usesSlot: boolean) {
  return {
    service: {
      event_type_id: TIPO, name: "Serviço", slug: "s", is_active: false, service_enabled: true,
      booking_mode: "individual", service_timezone: "America/Sao_Paulo", duration_minutes: 60,
      slot_interval_minutes: 60, service_revision: 1, requires_confirmation: false,
      destination_calendar_id: null, service_publication_mode: "none", google_event_uses_slot: usesSlot,
      schedule: [], professionals: [], resources: [], calendar_sources: [AGENDA.id],
    },
    resources: [], calendars: [AGENDA], blocks: [], lugares_ligado: false, preview: null,
  };
}

async function abrirAbaGoogleGuardando() {
  render(
    <QueryClientProvider client={queryClient}>
      <ConfiguracaoDoServico typeId={TIPO} name="Serviço" pessoas={[]} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  fireEvent.click(screen.getByRole("tab", { name: "Google" }));
  const caixa = screen.getByLabelText("Cada evento desta agenda ocupa uma vaga") as HTMLInputElement;
  fireEvent.click(caixa);
  AC.post.mockResolvedValue({ data: { future_reservations: 0 } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar programação" }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return caixa;
}

describe("opção por serviço — cada evento da agenda ocupa uma vaga", () => {
  it("nasce desligada e salvar sem marcar manda false", async () => {
    AC.get.mockResolvedValue({ data: serviceData(false) });
    render(
      <QueryClientProvider client={queryClient}>
        <ConfiguracaoDoServico typeId={TIPO} name="Serviço" pessoas={[]} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    fireEvent.click(screen.getByRole("tab", { name: "Google" }));
    const caixa = screen.getByLabelText("Cada evento desta agenda ocupa uma vaga") as HTMLInputElement;
    expect(caixa.checked).toBe(false);
    AC.post.mockResolvedValue({ data: { future_reservations: 0 } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar programação" }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(AC.post).toHaveBeenCalledWith(
      "/api/v1/agenda/servicos",
      expect.objectContaining({
        action: "configure",
        config: expect.objectContaining({ google_event_uses_slot: false }),
      }),
    );
  });

  it("ligar o interruptor salva true no mesmo contrato", async () => {
    AC.get.mockResolvedValue({ data: serviceData(false) });
    await abrirAbaGoogleGuardando();
    expect(AC.post).toHaveBeenCalledWith(
      "/api/v1/agenda/servicos",
      expect.objectContaining({
        action: "configure",
        config: expect.objectContaining({ google_event_uses_slot: true }),
      }),
    );
  });
});
