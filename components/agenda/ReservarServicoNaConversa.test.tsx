/** Desativar um tipo não desliga `service_enabled`; o servidor recusa horário de tipo desativado. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const getMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get: getMock, post: vi.fn() } }));

import { ReservarServicoNaConversa } from "./ReservarServicoNaConversa";

it("reserva pela conversa: oferece só o serviço ativo", async () => {
  getMock.mockResolvedValue({
    data: [
      { id: "s-desativado", name: "Massagem antiga", is_active: false, service_enabled: true, requires_confirmation: false },
      { id: "s-ativo", name: "Aula experimental", is_active: true, service_enabled: true, requires_confirmation: false },
    ],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ReservarServicoNaConversa contactId="c" conversationId="v" contactName="Ana" aberto onAbertoChange={() => {}} />
    </QueryClientProvider>,
  );
  const campo = await screen.findByLabelText("Serviço");
  expect(within(campo).getAllByRole("option").map((o) => o.textContent)).toEqual(["Aula experimental"]);
  expect(campo).toHaveValue("s-ativo");
});
