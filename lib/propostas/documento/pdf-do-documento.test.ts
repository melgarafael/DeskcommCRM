// @vitest-environment node
//
// O ambiente é `node` (e não o jsdom da suíte) porque os casos do cabeçalho
// precisam LER o texto de dentro do PDF: em jsdom o `pdfjs-dist` que o
// `extractPdfText` usa abre o arquivo e devolve "no text" com
// `Bad FCHECK in flate stream` — o mesmo motor que extrai o PDF do RAG na
// produção. Nenhum caso deste arquivo toca DOM: o react-pdf renderiza igual
// nos dois ambientes.
import { describe, expect, it } from "vitest";

import { extractPdfText } from "@/lib/ai/rag/extractors/pdf";

import { blocosDoDocumento, renderDocumentoPdf, type DocumentoPdfInput } from "./pdf-do-documento";

const secao = (id: string) => ({ id, title: id, body: `corpo ${id}`, faltantes: [] });

const BASE: DocumentoPdfInput = {
  titulo: "Proposta de Teste",
  numero: 12,
  ano: 2026,
  versao: 1,
  destinatario: { nome: "Maria" },
  secoes: [secao("summary"), secao("investment"), secao("terms")],
  itens: [{ descricao: "Site", quantidade: 1, precoUnitarioCents: 350000, descontoCents: 0, imagemUrl: null }],
  totalCents: 350000,
  moeda: "BRL",
  validUntil: "2026-10-16",
  condicoes: "50% no aceite",
  marca: { app_name: "Acme", accent_hex: null, logoUrl: null },
};

describe("blocosDoDocumento", () => {
  it("os itens entram logo depois da seção de investimento (§6.2 da spec de 21/09)", () => {
    expect(blocosDoDocumento(BASE.secoes).map((b) => (b.tipo === "itens" ? "itens" : b.secao.id))).toEqual([
      "summary",
      "investment",
      "itens",
      "terms",
    ]);
  });

  it("modelo sem seção de investimento: itens no fim", () => {
    expect(blocosDoDocumento([secao("a"), secao("b")]).map((b) => (b.tipo === "itens" ? "itens" : b.secao.id))).toEqual([
      "a",
      "b",
      "itens",
    ]);
  });

  it("zero seções: só os itens", () => {
    expect(blocosDoDocumento([])).toEqual([{ tipo: "itens" }]);
  });
});

describe("renderDocumentoPdf", () => {
  it("não imprime itens ou total quando o modelo oculta a tabela", async () => {
    const texto = await extractPdfText(await renderDocumentoPdf({ ...BASE, mostrarItens: false }));
    expect(texto).not.toContain("Site (x1)");
    expect(texto).not.toContain("Total:");
  });
  it("item sem preço imprime [a definir], e o total também — nunca R$ 0,00", async () => {
    const texto = await extractPdfText(
      await renderDocumentoPdf({
        ...BASE,
        itens: [
          ...BASE.itens,
          { descricao: "Item sem preço D", quantidade: 1, precoUnitarioCents: null, descontoCents: 0, imagemUrl: null },
        ],
      }),
    );
    expect(texto).toContain("Item sem preço D (x1)");
    expect(texto).toContain("[a definir]");
    expect(texto).toMatch(/Total:\s*\[a definir\]/);
    expect(texto).not.toContain("R$ 0,00");
  });
  it("caps an excessive discount at the item subtotal without reducing other items", async () => {
    const text = await extractPdfText(
      await renderDocumentoPdf({
        ...BASE,
        itens: [
          { descricao: "Setup", quantidade: 1, precoUnitarioCents: 1000, descontoCents: 1500 },
          { descricao: "Support", quantidade: 2, precoUnitarioCents: 2000, descontoCents: 500 },
        ],
        totalCents: 3500,
      }),
    );
    expect(text).toMatch(/Setup \(x1\)\s*R\$\s*0,00/);
    expect(text).toMatch(/Support \(x2\)\s*R\$\s*35,00/);
    expect(text).toMatch(/Total:\s*R\$\s*35,00/);
  });

  it("com todos os preços definidos o total sai em reais", async () => {
    const texto = await extractPdfText(await renderDocumentoPdf(BASE));
    expect(texto).not.toContain("[a definir]");
    expect(texto).toMatch(/Total:\s*R\$\s*3\.500,00/);
  });
  it("gera um PDF (buffer não vazio) com cabeçalho, seções e itens", async () => {
    const buf = await renderDocumentoPdf(BASE);
    expect(buf.byteLength).toBeGreaterThan(0);
  });

  it("gera mesmo com ZERO seções e sem número (rascunho), sem lançar", async () => {
    const buf = await renderDocumentoPdf({ ...BASE, secoes: [], numero: null, ano: null, condicoes: null, validUntil: null });
    expect(buf.byteLength).toBeGreaterThan(0);
  });

  // C2 da spec de 27/09 — a prévia ("Ver como o cliente recebe") não aloca
  // número, e o lugar que ele ocuparia no cabeçalho DIZ que não existe: um
  // lugar em branco ali se lê como "o PDF saiu incompleto".
  it("previa: onde entraria 'Proposta 0000/AAAA' aparece 'Prévia — sem número'", async () => {
    const buf = await renderDocumentoPdf({ ...BASE, numero: null, ano: null, previa: true });
    const texto = await extractPdfText(buf);
    expect(texto).toContain("Prévia — sem número");
    expect(texto).not.toContain("Proposta 0012/2026");
  });

  it("sem prévia e sem número, o cabeçalho não inventa número nem aviso", async () => {
    const buf = await renderDocumentoPdf({ ...BASE, numero: null, ano: null });
    const texto = await extractPdfText(buf);
    expect(texto).not.toContain("Prévia — sem número");
    expect(texto).not.toContain("Proposta 0000");
  });

  it("sem itens, o total zerado não aparece; com itens, aparece", async () => {
    const semItens = await extractPdfText(await renderDocumentoPdf({ ...BASE, itens: [], totalCents: 0 }));
    expect(semItens).not.toContain("Total:");
    expect(semItens).not.toContain("0,00");
    expect(await extractPdfText(await renderDocumentoPdf(BASE))).toContain("Total:");
  });

  it("o markdown da seção e das condições sai interpretado, sem os símbolos", async () => {
    const texto = await extractPdfText(
      await renderDocumentoPdf({
        ...BASE,
        secoes: [{ ...secao("a"), body: "**Condições**\n- primeira\n\nAssinatura: ____/____/______" }],
        condicoes: "Pague *hoje*",
      }),
    );
    expect(texto).toContain("Condições");
    expect(texto).toContain("primeira");
    expect(texto).toContain("____/____/______");
    expect(texto).not.toContain("*");
  });

  // O texto extraído não diz a fonte; o PDF, sim. Negrito+itálico é a única
  // combinação que nenhum estilo fixo do documento usa.
  it("negrito e itálico chegam à fonte do PDF", async () => {
    const fontes = async (condicoes: string) =>
      Buffer.from(await renderDocumentoPdf({ ...BASE, condicoes })).toString("latin1");
    expect(await fontes("Pague ***hoje***")).toContain("Helvetica-BoldOblique");
    expect(await fontes("Pague hoje")).not.toContain("Helvetica-BoldOblique");
  });
});
