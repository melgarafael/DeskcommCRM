// @vitest-environment jsdom
/** Aba Propostas do agente: a melhoria que uma pergunta protegida segura diz por quê e abre o teste. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ aplicar: vi.fn(), erro: vi.fn(), abrir: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: m.erro, success: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: m.abrir }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (frase: string) => frase }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));
vi.mock("@/hooks/ai/useAgentProposals", () => ({
  useAgentProposals: () => ({
    isLoading: false,
    data: { items: [{ id: "p", type: "playbook_bullet", content: "Confirme o nome.", proposed_at: "2026-01-01T00:00:00Z", applied_at: null }] },
  }),
  useApplyProposal: () => ({ isPending: false, mutateAsync: m.aplicar }),
}));

import { ProposalsPanel } from "@/app/app/ai/agents/[id]/_components/ProposalsPanel";
import { ApiError } from "@/lib/api/types";

afterEach(cleanup);

it("a recusa mostra a frase e o caminho até o teste; outro erro não oferece caminho", async () => {
  render(<ProposalsPanel agentId="a" active />);
  const aplicar = () => fireEvent.click(screen.getByRole("button", { name: "Aplicar como versão nova" }));
  m.aplicar.mockRejectedValueOnce(new ApiError(409, "trabalhadores_ensaio_piorou_caso_protegido", { ensaio_id: "t1" }, "r", "Segurada."));
  aplicar();
  await waitFor(() => expect(m.erro).toHaveBeenCalledWith("Segurada.", expect.objectContaining({ action: expect.anything() })));
  m.erro.mock.calls[0]![1].action.onClick();
  expect(m.abrir).toHaveBeenCalledWith("/app/trabalhadores/ensaios/t1");
  m.aplicar.mockRejectedValueOnce(new ApiError(422, "publish_failed", undefined, "r", "Publicação vetada."));
  aplicar();
  await waitFor(() => expect(m.erro).toHaveBeenLastCalledWith("Publicação vetada.", undefined));
});
