// @vitest-environment node
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

import type { EmpresaDoTitularRow, ExportPayload } from "@/lib/lgpd/export-collector";
import { renderLgpdPdf } from "@/lib/lgpd/pdf-renderer";

const EMPRESA = {
  id: "e1",
  legal_name: "JOAO CARLOS DA SILVA 52998224725",
  trade_name: "Silva Reparos",
  cnpj: "11.222.333/0001-81",
  normalized_cnpj: "11222333000181",
  legal_nature: "Empresário (Individual)",
  registration_status: "ATIVA",
  main_cnae_description: "Reparos em geral",
  street: "Rua das Flores",
  number: "10",
  city: "Recife",
  state: "PE",
  email: "joao@reparos.test",
  phone: "8133334444",
  created_at: "2030-01-02T10:00:00Z",
} as EmpresaDoTitularRow;

function payload(empresas: EmpresaDoTitularRow[] | undefined): ExportPayload {
  return {
    request_id: "3f2a9c10-0000-4000-8000-000000000001",
    organization_id: "8c1d4e20-0000-4000-8000-000000000002",
    organization_legal_name: "Bem Viver Servicos LTDA",
    organization_display_name: "Bem Viver",
    lei_citada: "LGPD Art. 18, II (Lei nº 13.709/2018)",
    documento_rotulo: "CPF",
    dpo_email: null,
    generated_at: "2030-01-02T13:05:00Z",
    no_local_footprint: false,
    contact: null,
    consents: [],
    conversations: [],
    messages_count_total: 0,
    messages_recent: [],
    group_messages_authored: [],
    leads: [],
    orders: [],
    appointments: [],
    webhook_captures: [],
    audit_log_extract: [],
    b2b: { pessoa: null, vinculos: [], ...(empresas ? { empresas } : {}), linhas_importadas: [] },
  } as unknown as ExportPayload;
}

async function texto(data: ExportPayload): Promise<string> {
  const bytes = await renderLgpdPdf(data);
  const fonts =
    join(
      dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")),
      "standard_fonts",
    ) + sep;
  const task = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: fonts });
  const doc = await task.promise;
  try {
    const partes: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const c = await (await doc.getPage(n)).getTextContent();
      partes.push(c.items.map((i) => ("str" in i ? i.str : "")).join(" "));
    }
    return partes.join("\n").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

it("o PDF traz o cadastro da empresa do titular, com o CPF da razão social mascarado", async () => {
  const t = await texto(payload([EMPRESA]));
  for (const v of [
    "Empresa em seu nome",
    "JOAO CARLOS DA SILVA ***.***.*47-25",
    "Silva Reparos",
    "11.222.333/0001-81",
    "Rua das Flores, 10, Recife, PE",
    "joao@reparos.test",
    "8133334444",
  ]) {
    expect(t).toContain(v);
  }
  expect(t).not.toContain("52998224725");
});

it("o número fiscal pessoal no lugar do CNPJ sai mascarado", async () => {
  const t = await texto(
    payload([{ ...EMPRESA, cnpj: "1759013776", normalized_cnpj: "1759013776" }]),
  );
  expect(t).toContain("******3776");
  expect(t).not.toContain("1759013776");
});

it("sem empresa do titular, a seção não aparece", async () => {
  expect(await texto(payload(undefined))).not.toContain("Empresa em seu nome");
});
