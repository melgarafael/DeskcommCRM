import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  usePipelines: () => ({ data: { data: [{ id: "p-1", name: "Vendas" }] }, isLoading: false }),
  usePipelineStages: (id: string | null) => ({
    data: id ? { data: { stages: [{ id: "s-1", name: "Novo" }] } } : undefined,
    isLoading: false,
  }),
  useCreateWebhookSource: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { CreateSourceDialog } from "@/app/app/webhooks/_components/CreateSourceDialog";

beforeEach(() => {
  // O Select do Radix usa estas funções, que o jsdom não tem.
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
});

it("liga Funil de entrada e Estágio de entrada aos seus seletores", async () => {
  const user = userEvent.setup();
  render(<CreateSourceDialog open onOpenChange={() => {}} onCreated={() => {}} />);

  const funil = screen.getByLabelText("Funil de entrada");
  const estagio = screen.getByLabelText("Estágio de entrada");
  expect(funil).toHaveRole("combobox");
  expect(funil).toHaveTextContent("Escolha o funil");
  expect(estagio).toHaveRole("combobox");
  expect(estagio).toHaveTextContent("Escolha o funil primeiro");
  expect(estagio).toBeDisabled();

  await user.click(screen.getByText("Funil de entrada"));
  expect(funil).toHaveAttribute("aria-expanded", "true");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(funil).toHaveTextContent("Vendas"));

  expect(estagio).toBeEnabled();
  await user.click(screen.getByText("Estágio de entrada"));
  expect(estagio).toHaveAttribute("aria-expanded", "true");
});
