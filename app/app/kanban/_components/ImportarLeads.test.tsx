/**
 * IMPORTAR LEADS EM LOTES — o diálogo de verdade, com o `fetch` devolvendo o
 * corpo da rota `/api/v1/leads/import`.
 *
 * O que se prende é o que atravessa a rede e o que a tela promete:
 *  - a planilha grande vira requisições de no máximo 500 linhas, todas para o
 *    MESMO funil, e o resumo soma as respostas;
 *  - o erro aparece na numeração da planilha original;
 *  - a rota de negócios NÃO deduplica: lote que falha não é reenviado sozinho,
 *    e a tela não oferece "continuar" sobre um lote de resultado incerto — só
 *    depois de uma parada pedida, quando nenhum lote ficou pela metade.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { definirOrgDaAba, HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { parseCsv } from "@/lib/contacts/csv";

import type { FunilDaLista } from "../_client";
import { ImportarLeads, type ResumoDaImportacao } from "./ImportarLeads";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

const FUNIS: FunilDaLista[] = [
  {
    id: "funil-1",
    name: "Vendas",
    slug: "vendas",
    description: null,
    position: 0,
    is_default: true,
  },
];

function planilha(n: number): File {
  const linhas = ["Negócio,Contato,Telefone"];
  for (let i = 1; i <= n; i += 1)
    linhas.push(`Venda ${i},Pessoa ${i},1199${String(i).padStart(7, "0")}`);
  return new File([linhas.join("\n")], "leads.csv", { type: "text/csv" });
}

interface Chamada {
  pipelineId: string;
  dados: number;
}

async function lerChamada(init: RequestInit | undefined): Promise<Chamada> {
  const form = init!.body as FormData;
  const arquivo = form.get("file") as File;
  return {
    pipelineId: String(form.get("pipeline_id")),
    dados: parseCsv(await arquivo.text()).length - 1,
  };
}

function ok(dados: number, erros: ResumoDaImportacao["erros"] = []): Response {
  const data: ResumoDaImportacao = {
    total_linhas: dados,
    criados: dados - erros.length,
    contatos_criados: dados - erros.length,
    erros,
    colunas_ignoradas: [],
  };
  return new Response(JSON.stringify({ data }), { status: 200 });
}

async function abrirEEnviar(arquivo: File, onImportado = vi.fn(), funis = FUNIS) {
  render(<ImportarLeads funis={funis} onImportado={onImportado} />);
  await userEvent.click(screen.getByTestId("abrir-importar-leads"));
  await userEvent.upload(screen.getByTestId("arquivo-de-leads"), arquivo);
  return onImportado;
}

beforeAll(() => {
  // O Radix Select pede APIs de ponteiro que o jsdom não tem.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe("ImportarLeads — planilha em lotes", () => {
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
    fetchMock.mockImplementation(async (_url, init) => ok((await lerChamada(init)).dados));

    await abrirEEnviar(planilha(1000));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get(HEADER_ORG_DA_ABA)).toBe("org-a");
    }
  });

  it("depois de uma recusa, o funil continua escolhível e a importação vai para o novo", async () => {
    const funis: FunilDaLista[] = [
      ...FUNIS,
      { ...FUNIS[0]!, id: "funil-2", name: "Pós-venda", slug: "pos-venda", is_default: false },
    ];
    const chamadas: Chamada[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const c = await lerChamada(init);
      chamadas.push(c);
      if (c.pipelineId === "funil-1") {
        return new Response(JSON.stringify({ error: { message: "Funil sem etapa aberta." } }), {
          status: 422,
        });
      }
      return ok(c.dados);
    });
    const usuario = userEvent.setup({ delay: null });

    await abrirEEnviar(planilha(3), vi.fn(), funis);
    expect(await screen.findByRole("alert")).toHaveTextContent("Funil sem etapa aberta.");

    const seletor = screen.getByRole("combobox");
    expect(seletor).not.toBeDisabled();
    await usuario.click(seletor);
    await usuario.click(await screen.findByRole("option", { name: "Pós-venda" }));
    expect(seletor).toHaveTextContent("Pós-venda");

    await usuario.upload(screen.getByTestId("arquivo-de-leads"), planilha(3));
    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-importacao")).toHaveTextContent("3 leads criados"),
    );
    expect(chamadas.map((c) => c.pipelineId)).toEqual(["funil-1", "funil-2"]);
  });

  it("trocar o funil depois de parar tira o Continuar: ele iria para o funil anterior", async () => {
    const funis: FunilDaLista[] = [
      ...FUNIS,
      { ...FUNIS[0]!, id: "funil-2", name: "Pós-venda", slug: "pos-venda", is_default: false },
    ];
    let liberarPrimeiro: () => void = () => {};
    const primeiroLiberado = new Promise<void>((r) => {
      liberarPrimeiro = r;
    });
    fetchMock.mockImplementation(async (_url, init) => {
      const c = await lerChamada(init);
      if (fetchMock.mock.calls.length === 1) await primeiroLiberado;
      return ok(c.dados);
    });
    const usuario = userEvent.setup({ delay: null });

    await abrirEEnviar(planilha(1201), vi.fn(), funis);
    await usuario.click(await screen.findByRole("button", { name: "Parar depois deste lote" }));
    liberarPrimeiro();
    expect(await screen.findByTestId("continuar-importacao")).toBeInTheDocument();

    await usuario.click(screen.getByRole("combobox"));
    await usuario.click(await screen.findByRole("option", { name: "Pós-venda" }));
    expect(screen.queryByTestId("continuar-importacao")).not.toBeInTheDocument();
  });

  it("1.201 linhas: três requisições ao mesmo funil, resumo somado e erro na linha da planilha", async () => {
    const chamadas: Chamada[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const c = await lerChamada(init);
      chamadas.push(c);
      // O terceiro lote recusa a SUA linha 2 — que é a 1.002 da planilha.
      const erros =
        chamadas.length === 3 ? [{ linha: 2, motivo: "sem nome do negócio nem do contato" }] : [];
      return ok(c.dados, erros);
    });

    const onImportado = await abrirEEnviar(planilha(1201));

    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-importacao")).toHaveTextContent("1200 leads criados"),
    );
    expect(chamadas.map((c) => c.dados)).toEqual([500, 500, 201]);
    expect(new Set(chamadas.map((c) => c.pipelineId))).toEqual(new Set(["funil-1"]));
    expect(screen.getByTestId("resumo-da-importacao")).toHaveTextContent("1201 linhas na planilha");
    expect(screen.getByText(/Linha 1002: sem nome do negócio nem do contato/)).toBeInTheDocument();
    expect(onImportado).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lote que falha NÃO é reenviado, e a tela não oferece continuar sobre ele", async () => {
    let n = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      n += 1;
      const c = await lerChamada(init);
      if (n === 2) return new Response("<html>504</html>", { status: 504 });
      return ok(c.dados);
    });

    await abrirEEnviar(planilha(1000));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("A importação parou a partir da linha 502");
    expect(aviso).toHaveTextContent("Confira o funil");
    // Uma tentativa por lote: o 504 pode ter gravado o lote inteiro.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("resumo-da-importacao")).toHaveTextContent("500 leads criados");
    expect(screen.queryByTestId("continuar-importacao")).not.toBeInTheDocument();
  });

  it("lote recusado pela rota: o recado dela, sem o aviso de lote incerto", async () => {
    let n = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      n += 1;
      const c = await lerChamada(init);
      if (n === 2) {
        return new Response(
          JSON.stringify({ error: { message: "Este funil não tem etapas abertas." } }),
          {
            status: 422,
          },
        );
      }
      return ok(c.dados);
    });

    await abrirEEnviar(planilha(1000));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent(
      "Este funil não tem etapas abertas. Recusado a partir da linha 502; as linhas anteriores já foram gravadas.",
    );
    expect(aviso).not.toHaveTextContent("pode ter entrado em parte");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("continuar-importacao")).not.toBeInTheDocument();
  });

  it("parar depois do lote atual e continuar dali, no mesmo funil", async () => {
    let liberarPrimeiro: () => void = () => {};
    const primeiroLiberado = new Promise<void>((r) => {
      liberarPrimeiro = r;
    });
    const chamadas: Chamada[] = [];
    fetchMock.mockImplementation(async (_url, init) => {
      const c = await lerChamada(init);
      chamadas.push(c);
      if (chamadas.length === 1) await primeiroLiberado;
      return ok(c.dados);
    });

    await abrirEEnviar(planilha(1201));

    await userEvent.click(await screen.findByRole("button", { name: "Parar depois deste lote" }));
    liberarPrimeiro();

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Importação interrompida.");
    expect(aviso).toHaveTextContent("a partir da linha 502");
    expect(chamadas).toHaveLength(1);

    await userEvent.click(screen.getByTestId("continuar-importacao"));
    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-importacao")).toHaveTextContent("1201 leads criados"),
    );
    expect(chamadas.map((c) => c.dados)).toEqual([500, 500, 201]);
    expect(new Set(chamadas.map((c) => c.pipelineId))).toEqual(new Set(["funil-1"]));
  });
});
