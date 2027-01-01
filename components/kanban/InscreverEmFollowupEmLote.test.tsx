import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InscreverEmFollowupEmLote } from "./InscreverEmFollowupEmLote";

/**
 * #5411 — a tela que dá chamador à rota do lote.
 *
 * O que este teste prende é o gesto inteiro, porque é ele que o parecer cobrou:
 * marcar vários negócios, pedir a PRÉVIA (que chama a rota com `simular: true`
 * e NÃO inscreve) e só então confirmar (segunda chamada, `simular: false`). Sem
 * o passo da prévia, o operador confirmaria às cegas um lote de 92 negócios.
 */

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ apiClient: { post, get } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

const SELECIONADOS = ["contato-a", "contato-b", "contato-c"];

const FLUXOS = {
  data: [
    { id: "fluxo-1", name: "Boas-vindas", status: "active", active_version_id: "v1" },
    { id: "fluxo-rascunho", name: "Rascunho", status: "draft", active_version_id: null },
  ],
};

function previaFalsa() {
  return {
    data: {
      simulado: true,
      total: 3,
      previa: [
        {
          // O "número" que a rota agrupa é o id da sessão (UUID); o que a tela
          // mostra é o `rotulo`. Antes este teste usava um telefone aqui e não
          // via que a tela imprimia o UUID.
          numero: "5e550000-0000-4000-8000-000000000001",
          rotulo: "Vendas",
          aceitos: 3,
          por_dia: 20,
          dias: 1,
          primeiro_inicio: "2026-03-11T13:00:00.000Z",
          fuso: "America/Sao_Paulo",
        },
      ],
    },
  };
}

describe("InscreverEmFollowupEmLote (#5411)", () => {
  beforeEach(() => {
    post.mockReset();
    get.mockReset();
    get.mockResolvedValue(FLUXOS);
  });

  it("pede a prévia antes de confirmar e só inscreve no segundo clique", async () => {
    post.mockImplementation(async (_url: string, corpo: { simular: boolean }) =>
      corpo.simular
        ? previaFalsa()
        : {
            data: {
              aceitos: 3,
              recusados: 0,
              previa: previaFalsa().data.previa,
              itens: SELECIONADOS.map((id) => ({
                lead_id: `lead-${id}`,
                contact_id: id,
                ok: true,
              })),
            },
          },
    );
    const user = userEvent.setup();
    const onConcluir = vi.fn();

    render(<InscreverEmFollowupEmLote selectedIds={SELECIONADOS} onConcluir={onConcluir} />);

    await user.click(screen.getByTestId("lote-inscrever-followup"));

    // O fluxo publicado é o primeiro; o rascunho não entra.
    await waitFor(() => expect(screen.getByTestId("followup-fluxo")).toHaveValue("fluxo-1"));

    await user.click(screen.getByTestId("followup-previa-botao"));

    await waitFor(() => expect(screen.getByTestId("followup-previa")).toBeInTheDocument());
    expect(post).toHaveBeenCalledTimes(1);
    const [, corpoPrevia] = post.mock.calls[0]!;
    expect(corpoPrevia).toMatchObject({
      pointer_id: "fluxo-1",
      lead_ids: SELECIONADOS,
      simular: true,
    });
    expect(corpoPrevia).not.toHaveProperty("contact_ids");
    // A prévia por número aparece ANTES do envio.
    const linha = screen.getByTestId("followup-previa-5e550000-0000-4000-8000-000000000001");
    expect(linha).toHaveTextContent("3 contatos em Vendas");
    expect(screen.queryByText(/5e550000-0000-4000-8000-000000000001/)).toBeNull();
    expect(linha).toHaveTextContent("20 por dia");
    expect(linha).toHaveTextContent("1 dia");

    // Confirmar só fica habilitado depois da prévia.
    const confirmar = screen.getByTestId("followup-confirmar");
    expect(confirmar).toBeEnabled();
    await user.click(confirmar);

    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    const [, corpoConfirmacao] = post.mock.calls[1]!;
    expect(corpoConfirmacao).toMatchObject({ simular: false, lead_ids: SELECIONADOS });
    // O resumo aparece ANTES de concluir: só fechar o resumo chama `onConcluir`.
    expect(await screen.findByTestId("followup-lote-resultado")).toHaveTextContent(
      "3 inscritos, 0 recusados.",
    );
    expect(onConcluir).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("followup-fechar"));
    expect(onConcluir).toHaveBeenCalledTimes(1);
  });

  it("mostra no resumo o motivo de cada recusa, inclusive negócio sem contato", async () => {
    post.mockImplementation(async (_url: string, corpo: { simular: boolean }) =>
      corpo.simular
        ? previaFalsa()
        : {
            data: {
              aceitos: 2,
              recusados: 3,
              previa: previaFalsa().data.previa,
              itens: [
                { lead_id: "lead-a", contact_id: "contato-a", ok: true },
                { lead_id: "lead-b", contact_id: "contato-b", ok: true },
                { lead_id: "lead-sem-contato", contact_id: null, ok: false, motivo: "sem_contato" },
                { lead_id: "lead-repetido", contact_id: "contato-a", ok: false, motivo: "conflict" },
                {
                  lead_id: "lead-sem-ofertas",
                  contact_id: "contato-c",
                  ok: false,
                  motivo: "contact_opted_out_of_marketing",
                },
              ],
            },
          },
    );
    const user = userEvent.setup();
    const onConcluir = vi.fn();

    render(
      <InscreverEmFollowupEmLote
        selectedIds={["lead-a", "lead-b", "lead-sem-contato", "lead-repetido"]}
        onConcluir={onConcluir}
        tituloDe={(id) => (id === "lead-sem-contato" ? "Cliente sem ficha" : undefined)}
      />,
    );

    await user.click(screen.getByTestId("lote-inscrever-followup"));
    await waitFor(() => expect(screen.getByTestId("followup-fluxo")).toHaveValue("fluxo-1"));
    await user.click(screen.getByTestId("followup-previa-botao"));
    await waitFor(() => expect(screen.getByTestId("followup-confirmar")).toBeEnabled());
    await user.click(screen.getByTestId("followup-confirmar"));

    const resultado = await screen.findByTestId("followup-lote-resultado");
    expect(resultado).toHaveTextContent("2 inscritos, 3 recusados.");
    const recusas = screen.getByTestId("followup-lote-recusas");
    expect(recusas).toHaveTextContent("Cliente sem ficha: Negócio sem contato vinculado.");
    expect(recusas).toHaveTextContent("lead-repetido: Contato já está em um follow-up ativo.");
    expect(recusas).toHaveTextContent(
      "lead-sem-ofertas: O contato pediu para não receber ofertas, e este fluxo é de Marketing.",
    );
  });

  it("não deixa confirmar antes de ver a prévia", async () => {
    const user = userEvent.setup();
    render(<InscreverEmFollowupEmLote selectedIds={SELECIONADOS} />);

    await user.click(screen.getByTestId("lote-inscrever-followup"));
    expect(screen.getByTestId("followup-confirmar")).toBeDisabled();
    expect(post).not.toHaveBeenCalled();
  });

  it("mostra o erro da rota quando a prévia falha", async () => {
    post.mockRejectedValueOnce(new Error("Fuso horário inexistente."));
    const user = userEvent.setup();
    render(<InscreverEmFollowupEmLote selectedIds={SELECIONADOS} />);

    await user.click(screen.getByTestId("lote-inscrever-followup"));
    await waitFor(() => expect(screen.getByTestId("followup-fluxo")).toHaveValue("fluxo-1"));
    await user.click(screen.getByTestId("followup-previa-botao"));

    await waitFor(() =>
      expect(screen.getByTestId("followup-lote-erro")).toHaveTextContent("Fuso horário inexistente."),
    );
    expect(screen.getByTestId("followup-confirmar")).toBeDisabled();
  });
});
