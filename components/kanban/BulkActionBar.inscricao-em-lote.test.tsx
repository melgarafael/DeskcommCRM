import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { BulkActionBar } from "./BulkActionBar";

/**
 * #5411 — o diálogo de inscrição em lote montado DENTRO da `BulkActionBar`.
 *
 * É o cenário que o parecer cobrou: a barra guarda ids de NEGÓCIO e `onConcluir`
 * é `onClear`, então limpar a seleção no clique de confirmar desmontava o
 * resumo antes de o operador lê-lo. O corpo precisa levar `lead_ids` (não
 * `contact_ids`) e o resumo precisa continuar na tela até o operador fechar.
 */

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ apiClient: { get, post, patch: vi.fn() } }));
vi.mock("@/hooks/kanban/useDestinosDeFunil", async (o) => ({
  ...(await o<Record<string, unknown>>()),
  useDestinosDeFunil: vi.fn(),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", async (o) => ({
  ...(await o<Record<string, unknown>>()),
  useIdioma: () => "pt-BR",
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u1", is_platform_admin: false }),
  useActiveOrg: () => ({ role: "manager" }),
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useBulkAction", () => ({
  useBulkAction: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/kanban/useMotivosDePerdaDoFunil", () => ({ useMotivosDePerdaDoFunil: () => [] }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({
  useLoseLead: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const LEADS = ["lead-1", "lead-2"];
const previa = [
  {
    numero: "5511900000001",
    aceitos: 2,
    por_dia: 20,
    dias: 1,
    primeiro_inicio: "2026-03-11T13:00:00.000Z",
    fuso: "America/Sao_Paulo",
  },
];

function Quadro() {
  const [sel, setSel] = useState<string[]>(LEADS);
  return (
    <BulkActionBar
      selectedIds={sel}
      stages={[{ id: "s1", name: "Novo" }] as never}
      pipelineId="p-1"
      tagsExistentes={[]}
      onClear={() => setSel([])}
    />
  );
}

describe("tri-5411 — o diálogo dentro da barra", () => {
  it("manda os ids do quadro como lead_ids, e o resumo sobrevive até o operador fechar", async () => {
    get.mockResolvedValue({
      data: [{ id: "fluxo-1", name: "Boas-vindas", status: "active", active_version_id: "v1" }],
    });
    post.mockImplementation(async (_u: string, c: { simular: boolean }) =>
      c.simular
        ? { data: { simulado: true, total: 2, previa, recusas: [] } }
        : {
            data: {
              aceitos: 2,
              recusados: 0,
              previa,
              itens: LEADS.map((leadId) => ({
                lead_id: leadId,
                contact_id: `contato-${leadId}`,
                ok: true,
              })),
            },
          },
    );
    const user = userEvent.setup();
    render(<Quadro />);

    await user.click(screen.getByTestId("lote-inscrever-followup"));
    await waitFor(() => expect(screen.getByTestId("followup-fluxo")).toHaveValue("fluxo-1"));
    await user.click(screen.getByTestId("followup-previa-botao"));
    await waitFor(() => expect(screen.getByTestId("followup-confirmar")).toBeEnabled());

    // (A) a barra guarda ids de NEGÓCIO; o corpo os rotula de `lead_ids`.
    expect(post.mock.calls[0]![1]).toMatchObject({ lead_ids: LEADS });
    expect(post.mock.calls[0]![1]).not.toHaveProperty("contact_ids");

    await user.click(screen.getByTestId("followup-confirmar"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));

    // (B) o operador vê o resultado depois de confirmar — a barra não desmonta
    // o diálogo antes disso.
    await waitFor(() =>
      expect(screen.getByTestId("followup-lote-resultado")).toHaveTextContent("2 inscritos"),
    );
    expect(screen.getByTestId("followup-lote-dialogo")).toBeInTheDocument();

    // Só ao fechar o resumo a seleção é limpa e a barra some.
    await user.click(screen.getByTestId("followup-fechar"));
    await waitFor(() => expect(screen.queryByTestId("lote-inscrever-followup")).not.toBeInTheDocument());
  });
});
