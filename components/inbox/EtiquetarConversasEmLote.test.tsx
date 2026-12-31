/**
 * O "Etiquetar" da barra de lote da Inbox (#2484).
 *
 * O que este teste prende:
 *
 * 1. A etiqueta escolhida vai para os CONTATOS das conversas marcadas, pela
 *    ação `tag` de `POST /api/v1/contacts/bulk` (a mesma da tela de Contatos),
 *    e a seleção é limpa depois do lote.
 * 2. "Remover etiqueta" manda `op: "remove"`, também pelo Enter no campo.
 * 3. Sem contato nas conversas marcadas, o botão fica desligado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    post,
    get: vi.fn(async () => ({ data: ["cliente-quente", "prospeccao"] })),
  },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/tags/ChipDeEtiqueta", () => ({
  ChipDeEtiqueta: ({ tag }: { tag: string }) => <span>{tag}</span>,
}));

import { EtiquetarConversasEmLote } from "./EtiquetarConversasEmLote";

function envolver(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("EtiquetarConversasEmLote", () => {
  beforeEach(() => post.mockReset());

  it("põe a etiqueta escolhida nos contatos das conversas marcadas e limpa a seleção", async () => {
    post.mockResolvedValue({ data: { feitos: 2, resultados: [{ id: "a", feito: true }, { id: "b", feito: true }] } });
    const onFeito = vi.fn();
    envolver(<EtiquetarConversasEmLote contatos={["a", "b"]} orgId="o1" pendente={false} onFeito={onFeito} />);

    await userEvent.click(screen.getByTestId("lote-etiquetar"));
    await userEvent.click(await screen.findByText("cliente-quente"));

    expect(post).toHaveBeenCalledWith("/api/v1/contacts/bulk", {
      action: "tag",
      ids: ["a", "b"],
      op: "add",
      tag: "cliente-quente",
    });
    await vi.waitFor(() => expect(onFeito).toHaveBeenCalled());
  });

  it("com Remover etiqueta, o Enter no campo tira a etiqueta digitada", async () => {
    post.mockResolvedValue({ data: { feitos: 1, resultados: [{ id: "a", feito: true }] } });
    envolver(<EtiquetarConversasEmLote contatos={["a"]} orgId="o1" pendente={false} onFeito={() => {}} />);

    await userEvent.click(screen.getByTestId("lote-etiquetar"));
    await userEvent.click(screen.getByTestId("lote-etiqueta-remove"));
    await userEvent.type(screen.getByTestId("lote-etiqueta-input"), "prospeccao{Enter}");

    expect(post).toHaveBeenCalledWith("/api/v1/contacts/bulk", {
      action: "tag",
      ids: ["a"],
      op: "remove",
      tag: "prospeccao",
    });
  });

  it("sem contato nas conversas marcadas, o botão fica desligado", () => {
    envolver(<EtiquetarConversasEmLote contatos={[]} orgId="o1" pendente={false} onFeito={() => {}} />);
    expect((screen.getByTestId("lote-etiquetar") as HTMLButtonElement).disabled).toBe(true);
  });
});
