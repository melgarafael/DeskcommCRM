/**
 * PLANILHA GRANDE ENTRA INTEIRA, EM LOTES.
 *
 * A rota de contatos recusa mais de 500 linhas por requisição, e quem opera com
 * volume tinha de dividir a planilha à mão no Excel. Aqui roda o diálogo de
 * VERDADE sobre o hook de verdade, com o `fetch` devolvendo o corpo da rota:
 * o que se prende é o que atravessa a rede — quantas requisições, quantas
 * linhas em cada uma, a soma do resumo e a linha do erro na numeração da
 * planilha original.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { definirOrgDaAba, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { parseCsv } from "@/lib/contacts/csv";
import { ImportContactsDialog } from "./ImportContactsDialog";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

function planilha(n: number): File {
  const linhas = ["nome,telefone"];
  for (let i = 1; i <= n; i += 1) linhas.push(`Pessoa ${i},1199${String(i).padStart(7, "0")}`);
  return new File([linhas.join("\n")], "contatos.csv", { type: "text/csv" });
}

async function linhasDoLote(init: RequestInit | undefined): Promise<string[][]> {
  const arquivo = (init!.body as FormData).get("file") as File;
  return parseCsv(await arquivo.text());
}

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), { status });
}

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ImportContactsDialog open onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

describe("ImportContactsDialog — planilha em lotes", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    definirOrgDaAba(null);
  });

  it("cada lote leva a organização da aba, como as mutações do apiClient", async () => {
    definirOrgDaAba({ orgId: "org-a", nome: null, idioma: null });
    fetchMock.mockImplementation(async (_url, init) => {
      const dados = (await linhasDoLote(init)).length - 1;
      return resposta({
        data: { total_linhas: dados, imported: dados, skipped_duplicates: 0, errors: [] },
      });
    });

    montar();
    await userEvent.upload(screen.getByLabelText("Arquivo CSV"), planilha(1000));
    await userEvent.click(screen.getByRole("button", { name: "Importar" }));

    await waitFor(() => expect(screen.getByText("Concluir")).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get(HEADER_ORG_DA_ABA)).toBe("org-a");
    }
  });

  it("1.201 linhas: três requisições de 500, 500 e 201, e o resumo soma as três", async () => {
    const tamanhos: number[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const linhas = await linhasDoLote(init);
      const dados = linhas.length - 1;
      tamanhos.push(dados);
      // O terceiro lote recusa a SUA linha 2 — que é a 1.002 da planilha.
      const errors = tamanhos.length === 3 ? [{ linha: 2, motivo: "telefone inválido" }] : [];
      return resposta({
        data: {
          total_linhas: dados,
          imported: dados - errors.length,
          skipped_duplicates: 0,
          errors,
        },
      });
    });

    montar();
    await userEvent.upload(screen.getByLabelText("Arquivo CSV"), planilha(1201));
    await userEvent.click(screen.getByRole("button", { name: "Importar" }));

    await waitFor(() => expect(screen.getByText("Concluir")).toBeInTheDocument());
    expect(tamanhos).toEqual([500, 500, 201]);
    expect(screen.getByTestId("resumo-dos-contatos")).toHaveTextContent("1201 linha(s) lidas");
    expect(screen.getByTestId("resumo-dos-contatos")).toHaveTextContent("1200 importado(s)");
    expect(screen.getByText(/Linha 1002: telefone inválido/)).toBeInTheDocument();
  });

  it("lote que não volta: os anteriores ficam, a tela diz a linha e continua dali", async () => {
    let chamada = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      chamada += 1;
      const dados = (await linhasDoLote(init)).length - 1;
      // O segundo lote falha; a pessoa decide quando continuar.
      if (chamada === 2) return resposta({ error: { message: "Gateway Timeout" } }, 504);
      return resposta({
        data: { total_linhas: dados, imported: dados, skipped_duplicates: 0, errors: [] },
      });
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    montar();
    await userEvent.upload(screen.getByLabelText("Arquivo CSV"), planilha(1000));
    await userEvent.click(screen.getByRole("button", { name: "Importar" }));

    const aviso = await screen.findByRole("alert", {}, { timeout: 10_000 });
    expect(aviso).toHaveTextContent("a partir da linha 502");
    expect(screen.getByRole("status")).toHaveTextContent(
      "totais de importados e já existentes podem não refletir",
    );
    expect(screen.getByTestId("resumo-dos-contatos")).toHaveTextContent("500 importado(s)");

    await userEvent.click(screen.getByRole("button", { name: "Continuar de onde parou" }));
    await waitFor(() =>
      expect(screen.getByTestId("resumo-dos-contatos")).toHaveTextContent("1000 importado(s)"),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  /**
   * #5296 (saída 2) — a opção é EXPLÍCITA e DESMARCADA por padrão.
   *
   * O que se prende aqui é o contrato da tela com a rota: desmarcada não manda
   * o campo (comportamento de hoje), marcada manda `acrescentar_etiquetas=true`
   * em TODOS os lotes, e o resumo mostra o que foi acrescentado.
   */
  it("a opção de acrescentar etiquetas só vai no multipart quando marcada", async () => {
    fetchMock.mockImplementation(async () =>
      resposta({
        data: {
          total_linhas: 1,
          imported: 0,
          skipped_duplicates: 0,
          tagged_existing: 1,
          tags_added: 2,
          errors: [],
        },
      }),
    );

    montar();
    const opcao = screen.getByTestId("acrescentar-etiquetas") as HTMLInputElement;
    expect(opcao.checked).toBe(false);

    await userEvent.upload(screen.getByLabelText("Arquivo CSV"), planilha(1));
    await userEvent.click(opcao);
    await userEvent.click(screen.getByRole("button", { name: "Importar" }));

    await waitFor(() => expect(screen.getByText("Concluir")).toBeInTheDocument());
    const enviado = (fetchMock.mock.calls[0]![1]!.body as FormData).get("acrescentar_etiquetas");
    expect(enviado).toBe("true");
    expect(screen.getByTestId("resumo-etiquetas")).toHaveTextContent(
      "1 já existente(s) com etiqueta acrescentada · 2 etiqueta(s) acrescentada(s)",
    );
  });

  /**
   * #6227 — o contador de "quem entrou na lista" vem por lote (`added_to_list`)
   * e precisa ser somado; entregar só o último lote (ou só `imported`) repetia
   * o "0 entraram" quando o contato já existia.
   */
  it("soma added_to_list de todos os lotes e entrega entraramNaLista ao formulário", async () => {
    let chamada = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      chamada += 1;
      const dados = (await linhasDoLote(init)).length - 1;
      return resposta({
        data: {
          total_linhas: dados,
          imported: 0,
          skipped_duplicates: 0,
          tagged_existing: dados,
          tags_added: dados,
          added_to_list: chamada,
          errors: [],
        },
      });
    });
    const aoImportar = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ImportContactsDialog
          open
          onOpenChange={() => {}}
          etiquetaDaLeva="planilha-20261215-abc123"
          aoImportar={aoImportar}
        />
      </QueryClientProvider>,
    );

    await userEvent.upload(screen.getByLabelText("Arquivo CSV"), planilha(1001));
    await userEvent.click(screen.getByRole("button", { name: "Importar" }));
    await waitFor(() => expect(screen.getByText("Concluir")).toBeInTheDocument());

    expect(chamada).toBe(3);
    expect(aoImportar).toHaveBeenCalledWith({
      importados: 0,
      jaExistiam: 0,
      entraramNaLista: 6,
      etiqueta: "planilha-20261215-abc123",
    });
  });

  /**
   * Medido pela tela na vps-teste: o Cancelar chamava `onOpenChange(false)`
   * direto, sem o reset que o Esc e o X faziam, e quem reabria o diálogo
   * encontrava a opção ainda marcada — a próxima planilha somaria etiquetas sem
   * a pessoa ter pedido. O pai aqui é de verdade: guarda `open` e reabre.
   */
  it("fechar pelo Cancelar e reabrir volta com a opção desmarcada", async () => {
    function Pai() {
      const [aberto, setAberto] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setAberto(true)}>
            reabrir
          </button>
          <ImportContactsDialog open={aberto} onOpenChange={setAberto} />
        </>
      );
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <Pai />
      </QueryClientProvider>,
    );

    await userEvent.click(screen.getByTestId("acrescentar-etiquetas"));
    expect((screen.getByTestId("acrescentar-etiquetas") as HTMLInputElement).checked).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByTestId("acrescentar-etiquetas")).toBeNull());

    await userEvent.click(screen.getByText("reabrir"));
    expect((screen.getByTestId("acrescentar-etiquetas") as HTMLInputElement).checked).toBe(false);
  });
});
