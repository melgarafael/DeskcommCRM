/**
 * #5649 — subir a planilha direto na tela Nova campanha.
 *
 * O botão gera a etiqueta da leva, abre o MESMO diálogo de importação de
 * Contatos (passando a etiqueta por prop) e, quando a importação termina,
 * preenche o recorte do público com ela — sem passar por Contatos › Importar
 * CSV. A tela mostra quantos entraram e quantos já existiam no CRM, para o
 * operador não confundir "linhas da planilha" com "gente nesta campanha".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NovaCampanha } from "@/app/app/campaigns/new/_client";
import { acrescentarEtiqueta, etiquetaDaLeva } from "@/lib/campanhas/leva-da-planilha";

const post = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post } }));
vi.mock("@/hooks/campanhas/useCampanhas", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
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
    aoImportar?: (d: {
      importados: number;
      jaExistiam: number;
      entraramNaLista: number;
      etiqueta: string | null;
    }) => void;
  }) =>
    open ? (
      <div data-testid="dialogo-da-planilha" data-etiqueta={etiquetaDaLeva ?? ""}>
        <button
          type="button"
          onClick={() =>
            // #6227 — 5 criados + 2 que já existiam e ganharam a etiqueta da leva:
            // a tela conta os 7 que ENTRARAM, não só os 5 criados.
            aoImportar?.({
              importados: 5,
              jaExistiam: 2,
              entraramNaLista: 7,
              etiqueta: etiquetaDaLeva ?? null,
            })
          }
        >
          simular-importacao
        </button>
        <button
          type="button"
          onClick={() =>
            aoImportar?.({
              importados: 0,
              jaExistiam: 0,
              entraramNaLista: 1,
              etiqueta: etiquetaDaLeva ?? null,
            })
          }
        >
          tag-existing
        </button>
      </div>
    ) : null,
}));

beforeEach(() => {
  post.mockReset().mockResolvedValue({
    data: {
      elegiveis: 42,
      excluidos: 9,
      motivos: { limit: 9 },
      legenda: { limit: "acima do limite" },
      truncado: true,
    },
  });
});

function renderCampaign() {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <NovaCampanha />
    </QueryClientProvider>,
  );
  return client;
}

const preview = () => fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
// Desde a #6404 o campo é seletor de chips: o rótulo aponta para a caixa de busca.
const campoDasEtiquetas = () =>
  screen.getByLabelText("Com alguma destas etiquetas") as HTMLInputElement;
const chipDaLeva = (etiqueta: string) =>
  within(screen.getByTestId("campo-com-tags")).getByRole("button", {
    name: `Remover etiqueta ${etiqueta}`,
  });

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
    renderCampaign();

    expect(screen.queryByTestId("dialogo-da-planilha")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));

    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    expect(dialogo.dataset.etiqueta).toMatch(/^planilha-\d{8}-[a-z0-9]{6}$/);
  });

  it("ao terminar, o recorte vira a etiqueta da leva e a tela conta quem entrou", async () => {
    renderCampaign();
    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));
    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    const etiqueta = dialogo.dataset.etiqueta!;

    fireEvent.click(screen.getByRole("button", { name: "simular-importacao" }));

    await waitFor(() => expect(chipDaLeva(etiqueta)).toBeInTheDocument());
    expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
      "7 contatos desta planilha entraram nesta lista",
    );
    expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
      "2 já existiam no CRM e não entraram por esta lista",
    );
  });

  it("a prévia passa a consultar a etiqueta da leva, sem perder o que já estava digitado", async () => {
    renderCampaign();
    fireEvent.change(campoDasEtiquetas(), { target: { value: "vip" } });

    fireEvent.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));
    const dialogo = await screen.findByTestId("dialogo-da-planilha");
    const etiqueta = dialogo.dataset.etiqueta!;
    fireEvent.click(screen.getByRole("button", { name: "simular-importacao" }));
    await waitFor(() => expect(chipDaLeva(etiqueta)).toBeInTheDocument());
    // O texto ainda digitado, sem Enter, continua no campo e vale no filtro.
    expect(campoDasEtiquetas().value).toBe("vip");

    preview();
    await screen.findByText("42");
    expect(post).toHaveBeenCalledWith(
      "/api/v1/campaigns/preview",
      expect.objectContaining({
        audience_filter: expect.objectContaining({
          com_alguma_tag: expect.arrayContaining(["vip", etiqueta]),
        }),
      }),
    );

    // A second spreadsheet can tag existing contacts without inserting anyone.
    fireEvent.click(screen.getByRole("button", { name: "tag-existing" }));
    expect(chipDaLeva(etiqueta)).toBeInTheDocument();
    expect(campoDasEtiquetas().value).toBe("vip");
    expect(screen.queryByText("42")).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });
});

describe("new campaign audience preview", () => {
  it("keeps the count when renaming but clears the full preview when the filter is removed", async () => {
    renderCampaign();
    fireEvent.change(campoDasEtiquetas(), { target: { value: "vip" } });
    preview();
    await screen.findByText("42");
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Sale" } });
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("9 — acima do limite")).toBeInTheDocument();
    expect(screen.getByText(/bateu o teto de 20\.000/)).toBeInTheDocument();

    fireEvent.change(campoDasEtiquetas(), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Ver quantas pessoas" })).toBeDisabled();
    expect(screen.queryByText("42")).toBeNull();
    expect(screen.queryByText("9 — acima do limite")).toBeNull();
    expect(screen.queryByText(/bateu o teto de 20\.000/)).toBeNull();
  });

  it("discards a late response after a message change and allows a fresh preview", async () => {
    const client = renderCampaign();
    const pending = Promise.withResolvers<unknown>();
    post.mockReturnValueOnce(pending.promise);
    fireEvent.change(campoDasEtiquetas(), { target: { value: "vip" } });
    preview();
    await screen.findByText("Contando…");
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), {
      target: { value: "Oi {{nome}}" },
    });
    expect(screen.getByRole("button", { name: "Ver quantas pessoas" })).toBeEnabled();

    pending.resolve({ data: { elegiveis: 15, excluidos: 0 } });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(screen.queryByText("15")).toBeNull();
    preview();
    await screen.findByText("42");
    expect(post).toHaveBeenCalledTimes(2);
  });
});
