/**
 * #5649 — subir a planilha direto na tela Nova campanha.
 *
 * O botão gera a etiqueta da leva, abre o MESMO diálogo de importação de
 * Contatos (passando a etiqueta por prop) e, quando a importação termina,
 * preenche o recorte do público com ela — sem passar por Contatos › Importar
 * CSV. A tela mostra quantos entraram e quantos já existiam no CRM, para o
 * operador não confundir "linhas da planilha" com "gente nesta campanha".
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NovaCampanha } from "@/app/app/campaigns/new/_client";
import { acrescentarEtiqueta, etiquetaDaLeva } from "@/lib/campanhas/leva-da-planilha";

const estado = vi.hoisted(() => ({
  previa: {
    isPending: false,
    mutate: vi.fn((_corpo: Record<string, unknown>) => undefined),
    data: null as unknown,
  },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
  usePreviaDaAudiencia: () => estado.previa,
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/components/campaigns/ArquivoDaCampanha", () => ({ ArquivoDaCampanha: () => null }));
vi.mock("@/components/variaveis/SeletorDeVariavel", () => ({ SeletorDeVariavel: () => null }));
vi.mock("@/components/variaveis/PreviaComValores", () => ({ PreviaComValores: () => null }));
// O diálogo real tem suíte própria (rota + envio). Aqui ele é a FRONTEIRA: o
// que esta tela promete é passar a etiqueta e usar o desfecho.
vi.mock("@/components/contacts/ImportContactsDialog", () => ({
  ImportContactsDialog: ({
    open,
    etiquetaDaLeva,
    aoImportar,
  }: {
    open: boolean;
    etiquetaDaLeva?: string;
    aoImportar?: (d: { importados: number; jaExistiam: number; etiqueta: string | null }) => void;
  }) =>
    open ? (
      <div data-testid="dialogo-da-planilha" data-etiqueta={etiquetaDaLeva ?? ""}>
        <button
          type="button"
          onClick={() =>
            aoImportar?.({ importados: 7, jaExistiam: 2, etiqueta: etiquetaDaLeva ?? null })
          }
        >
          simular-importacao
        </button>
      </div>
    ) : null,
}));

beforeEach(() => {
  estado.previa.mutate.mockClear();
  estado.previa.data = null;
});

const campoDasEtiquetas = () =>
  screen.getByLabelText("Com alguma destas etiquetas") as HTMLInputElement;

describe("#5649 — a etiqueta da leva", () => {
  it("carrega a data da planilha e cabe no teto de 40 da etiqueta de contato", () => {
    expect(etiquetaDaLeva(new Date(2026, 11, 5), "ab12f9")).toBe("planilha-20261205-ab12f9");
    expect(etiquetaDaLeva().length).toBeLessThanOrEqual(40);
  });

  it("entra no campo sem repetir e sem perder o que já estava digitado", () => {
    expect(acrescentarEtiqueta("vip, recorrente", "planilha-20261205-ab12f9")).toBe(
      "vip,recorrente,planilha-20261205-ab12f9",
    );
    expect(
      acrescentarEtiqueta("vip,planilha-20261205-ab12f9", "planilha-20261205-ab12f9"),
    ).toBe("vip,planilha-20261205-ab12f9");
  });

  it("no teto de 10 do filtro, a leva entra e a lista cede o último item", () => {
    const cheio = Array.from({ length: 10 }, (_, i) => `tag${i}`).join(",");
    expect(acrescentarEtiqueta(cheio, "planilha-20261205-ab12f9").split(",")).toEqual([
      ...Array.from({ length: 9 }, (_, i) => `tag${i}`),
      "planilha-20261205-ab12f9",
    ]);
  });
});

describe("#5649 — planilha direto no público da nova campanha", () => {
  it("o botão abre o diálogo de importação com a etiqueta da leva gerada", async () => {
    render(<NovaCampanha />);

    expect(screen.queryByTestId("dialogo-da-planilha")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));

    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    expect(dialogo.dataset.etiqueta).toMatch(/^planilha-\d{8}-[a-z0-9]{6}$/);
  });

  it("ao terminar, o recorte vira a etiqueta da leva e a tela conta quem entrou", async () => {
    render(<NovaCampanha />);
    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));
    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    const etiqueta = dialogo.dataset.etiqueta!;

    fireEvent.click(screen.getByRole("button", { name: "simular-importacao" }));

    await waitFor(() => expect(campoDasEtiquetas().value).toBe(etiqueta));
    expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
      "7 contatos desta planilha entraram nesta lista",
    );
    expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
      "2 já existiam no CRM e não entraram por esta lista",
    );
  });

  it("a prévia passa a consultar a etiqueta da leva, sem perder o que já estava digitado", async () => {
    render(<NovaCampanha />);
    fireEvent.change(campoDasEtiquetas(), { target: { value: "vip" } });

    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));
    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    const etiqueta = dialogo.dataset.etiqueta!;
    fireEvent.click(screen.getByRole("button", { name: "simular-importacao" }));
    await waitFor(() => expect(campoDasEtiquetas().value).toBe(`vip,${etiqueta}`));

    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      audience_filter: { com_alguma_tag: ["vip", etiqueta] },
    });
  });
});
