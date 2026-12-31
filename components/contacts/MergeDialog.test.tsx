/**
 * O DIÁLOGO DE JUNÇÃO NOMEIA O DOCUMENTO DO PAÍS DA ORGANIZAÇÃO (#7546).
 *
 * O motivo `cpf` da varredura de duplicados é o documento local, não o CPF:
 * em Portugal o grupo tem de dizer "mesmo NIF". Organização sem país segue o
 * Brasil, como o resto do produto (`perfilDoPais(null)`).
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MergeDialog } from "./MergeDialog";

const { pais } = vi.hoisted(() => ({ pais: { atual: null as string | null } }));

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", role: "manager", country: pais.atual }),
}));
vi.mock("@/hooks/contacts/useContactDuplicates", () => ({
  useContactDuplicates: () => ({
    isLoading: false,
    data: {
      data: [
        {
          chave: "g1",
          motivos: ["cpf", "telefone"],
          principal_sugerido: "c1",
          contatos: [
            { id: "c1", name: "Ana", display_name: null, address_book_name: null, email: null, phone_number: null, created_at: "2026-01-01T00:00:00Z", last_activity_at: null },
            { id: "c2", name: "Ana S.", display_name: null, address_book_name: null, email: null, phone_number: null, created_at: "2026-01-02T00:00:00Z", last_activity_at: null },
          ],
        },
      ],
      meta: { varreu_tudo: true },
    },
  }),
}));
vi.mock("@/hooks/contacts/useMergeContacts", () => ({
  useMergeContacts: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/contacts/useDispensarParecido", () => ({
  useDispensarParecido: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

beforeEach(() => {
  pais.atual = null;
});

describe("MergeDialog — rótulo do documento por país (#7546)", () => {
  it("em Portugal agrupa por \"mesmo NIF\", sem mencionar CPF", () => {
    pais.atual = "PT";
    render(<MergeDialog open onOpenChange={() => {}} />);
    expect(screen.getByText(/mesmo NIF, mesmo telefone/)).toBeInTheDocument();
    expect(screen.queryByText(/CPF/)).not.toBeInTheDocument();
  });

  it("organização sem país segue o Brasil: \"mesmo CPF\"", () => {
    render(<MergeDialog open onOpenChange={() => {}} />);
    expect(screen.getByText(/mesmo CPF, mesmo telefone/)).toBeInTheDocument();
  });
});
