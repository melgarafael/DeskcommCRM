/** O quadro "Aguardando aprovação" da Memória da IA: o que mostra e o que cada botão pede. */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OrgMemoryEntryRow } from "@/hooks/ai/useOrgMemory";

const h = vi.hoisted(() => ({ decidir: vi.fn(), toast: vi.fn(), entradas: [] as unknown[] }));

vi.mock("@/hooks/ai/useOrgMemory", () => ({
  useOrgMemory: () => ({ data: { document: null, versions: [], entries: h.entradas } }),
  usePublishOrgMemory: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateOrgMemoryEntry: () => ({ mutate: vi.fn(), isPending: false }),
  useSetOrgMemoryEntryStatus: () => ({
    isPending: false,
    mutate: (input: unknown, opts?: { onSuccess?: () => void }) => {
      h.decidir(input);
      opts?.onSuccess?.();
    },
  }),
  useSetOrgMemoryEntryValidity: () => ({ mutate: vi.fn(), isPending: false }),
  useOrgMemoryVersion: () => ({ isLoading: false, data: null }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({ usePermission: () => true }));
vi.mock("@/app/actions/settings/definirLimiteDoPesoDaMemoria", () => ({
  definirLimiteDoPesoDaMemoria: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: h.toast, error: vi.fn(), info: vi.fn() } }));

import { OrgMemoryClient, pesoDaMemoriaEmTokens } from "@/app/app/ai/memory/_client";

const ATIVA: OrgMemoryEntryRow = {
  id: "a1",
  title: "Chamar pelo nome",
  body: "Chame o cliente pelo primeiro nome.",
  source: "manual",
  status: "active",
  created_at: "2026-11-01T10:00:00Z",
  valid_until: null,
};
const PENDENTE: OrgMemoryEntryRow = {
  id: "p1",
  title: "Entrega aos sábados",
  body: "A loja entrega **aos sábados** <b>até 12h</b>.",
  source: "agent",
  status: "proposed",
  created_at: "2026-11-02T10:00:00Z",
  valid_until: "2026-11-30",
};

function montar(entradas: OrgMemoryEntryRow[]) {
  h.entradas = entradas;
  render(
    <OrgMemoryClient
      initialState={{ document: null, versions: [], entries: entradas }}
      hoje="2026-11-06"
      limiteDoAviso={4000}
      podeEditarOLimite={false}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("Aguardando aprovação", () => {
  it("mostra a contagem, o texto literal e quem escreveu, fora da lista de aprendizados", () => {
    montar([ATIVA, PENDENTE]);
    const quadro = within(screen.getByTestId("memoria-pendentes"));
    expect(quadro.getByText("Aguardando aprovação")).toBeTruthy();
    expect(quadro.getByText("1")).toBeTruthy();
    expect(quadro.getByText("A loja entrega **aos sábados** <b>até 12h</b>.")).toBeTruthy();
    expect(quadro.getByText("anotado pelo agente")).toBeTruthy();
    expect(quadro.queryByText("Chamar pelo nome")).toBeNull();
    expect(screen.getAllByText("Entrega aos sábados")).toHaveLength(1);
  });

  it("Aprovar ativa e Descartar arquiva, com a frase de cada decisão", async () => {
    const user = userEvent.setup();
    montar([PENDENTE]);
    await user.click(screen.getByRole("button", { name: "Aprovar: Entrega aos sábados" }));
    expect(h.decidir).toHaveBeenLastCalledWith({ id: "p1", status: "active" });
    expect(h.toast).toHaveBeenLastCalledWith("Anotação aprovada — já vale para todos os agentes.");
    await user.click(screen.getByRole("button", { name: "Descartar: Entrega aos sábados" }));
    expect(h.decidir).toHaveBeenLastCalledWith({ id: "p1", status: "archived" });
    expect(h.toast).toHaveBeenLastCalledWith("Anotação descartada.");
  });

  it("sem pendente o quadro não aparece, e a pendente não pesa na memória", () => {
    montar([ATIVA]);
    expect(screen.queryByTestId("memoria-pendentes")).toBeNull();
    expect(pesoDaMemoriaEmTokens("", [ATIVA, PENDENTE], "2026-11-06")).toBe(
      pesoDaMemoriaEmTokens("", [ATIVA], "2026-11-06"),
    );
  });
});

describe("anotação ativa do agente", () => {
  it("aparece em Aprendizados com o selo de quem escreveu, e Arquivar a tira do atendimento", async () => {
    const user = userEvent.setup();
    montar([{ ...PENDENTE, id: "a2", status: "active" }]);
    expect(screen.queryByTestId("memoria-pendentes")).toBeNull();
    expect(screen.getByText("anotado pelo agente")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Entrega aos sábados/ }));
    await user.click(screen.getByRole("button", { name: "Arquivar" }));
    expect(h.decidir).toHaveBeenLastCalledWith({ id: "a2", status: "archived" });
  });
});
