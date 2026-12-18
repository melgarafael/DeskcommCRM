// @vitest-environment node
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * OS CAMPOS PERSONALIZADOS DO NEGÓCIO SAEM NA CÓPIA DO TITULAR; A DESCRIÇÃO
 * NÃO SAI EM PAÍS NENHUM (issue #6578).
 *
 * O passo 5 de `fn_lgpd_cascade_redact_contact` apaga `crm_leads.description` e
 * `crm_leads.custom_fields` ao anonimizar. Os campos personalizados são onde
 * operadores guardam NIF e morada de faturação: saem no `data.json`, nos dois
 * países. A descrição é TEXTO LIVRE escrito pela equipe ou pela IA
 * (`crm_create_lead`/`crm_update_lead` por token), e a linha não guarda quem
 * escreveu: "a cascata apaga, então sai" não vale para ela. Pela 1A do doc 110
 * (texto que pode ter sido da IA, sem registro de quem, sai — o precedente é a
 * passagem `mcp_externo`), ela fica fora do arquivo em todo país, Portugal
 * incluso. Como nada a usa, o coletor nem a busca (assim nenhum consumidor de
 * `payload.leads`, como a prévia, a recebe); `CAMPOS_DA_EQUIPE` segue de guarda.
 * E o PDF não a imprime em país nenhum.
 *
 * O banco falso devolve só as colunas pedidas no `select` (#5962): sem
 * `custom_fields` no `select`, a linha chega sem eles e este teste reprova.
 */

const mock = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mock.admin }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { collectExportData } from "@/lib/lgpd/export-collector";
import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import { renderLgpdPdf } from "@/lib/lgpd/pdf-renderer";
import { clienteEmMemoria, type Linha } from "@/tests/helpers/coletor-em-memoria";

const ORG = "org-a";
const CONTATO = "contato-a";
const request = { organizationId: ORG, requestId: "export-6578", contactId: CONTATO, externalCustomerId: null };

const DESCRICAO = "Faturar à firma do cliente; entregar na Rua das Flores 10, Porto";
const CAMPOS = { nif: "123456789", morada_fiscal: "Rua das Flores 10, Porto" };

let linhas: Record<string, Linha[]>;

beforeEach(() => {
  linhas = {
    organizations: [{ id: ORG, legal_name: "Controladora Real LDA", display_name: "Marca", dpo_email: null }],
    contacts: [{ id: CONTATO, organization_id: ORG, name: "João", created_at: "2026-12-01T00:00:00Z" }],
    crm_leads: [
      {
        id: "negocio-a",
        organization_id: ORG,
        contact_id: CONTATO,
        pipeline_id: "funil-a",
        stage_id: "etapa-a",
        title: "Compra do João",
        description: DESCRICAO,
        custom_fields: CAMPOS,
        status: "open",
        value_cents: 120000,
        currency: "EUR",
        created_at: "2026-12-02T00:00:00Z",
        // Controle: coluna que existe na linha e NÃO foi decidida como dado do titular.
        lost_reason: "texto da equipe",
      },
    ],
  };
  mock.admin.mockReturnValue(clienteEmMemoria({ linhas: () => linhas }));
});

async function textoDoPdf(bytes: Uint8Array | Buffer): Promise<string> {
  const fonts =
    join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "standard_fonts") + sep;
  const task = getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: fonts });
  const documento = await task.promise;
  try {
    const paginas: string[] = [];
    for (let n = 1; n <= documento.numPages; n++) {
      const conteudo = await (await documento.getPage(n)).getTextContent();
      paginas.push(conteudo.items.map((i) => ("str" in i ? i.str : "")).join(" "));
    }
    return paginas.join("\n").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

describe("LGPD: o negócio do titular — campos personalizados no arquivo, descrição fora (#6578)", () => {
  it("o coletor pede os campos personalizados, não a descrição, e o data.json os leva nos dois países", async () => {
    const payload = await collectExportData(request);
    expect(payload.leads).toEqual([expect.objectContaining({ id: "negocio-a", custom_fields: CAMPOS })]);
    expect(payload.leads[0]).not.toHaveProperty("description");
    // Controle: o recorte do select continua valendo — o que não foi decidido não vaza.
    expect(payload.leads[0]).not.toHaveProperty("lost_reason");

    for (const pais of ["BR", "PT"]) {
      expect(copiaDoTitular(payload, pais).leads, pais).toEqual([
        expect.objectContaining({ title: "Compra do João", custom_fields: CAMPOS }),
      ]);
    }
  });

  it("a descrição não sai em país nenhum: Portugal, Brasil e país sem decisão (doc 110, 1A)", async () => {
    const payload = await collectExportData(request);
    for (const pais of ["PT", "BR", "XI"]) {
      const [negocio] = copiaDoTitular(payload, pais).leads as Array<Record<string, unknown>>;
      expect(negocio, pais).not.toHaveProperty("description");
      expect(JSON.stringify(copiaDoTitular(payload, pais)), pais).not.toContain(DESCRICAO);
    }
  });

  it("o PDF não imprime a descrição e continua nomeando o controlador", async () => {
    const payload = await collectExportData(request);
    const texto = await textoDoPdf(await renderLgpdPdf(payload));
    expect(texto).toContain("Compra do João");
    // Controle de sonda: um trecho curto da descrição, que o corte de linha do PDF não parte.
    expect(texto).not.toContain("Rua das Flores");
    expect(texto).toContain("Controladora Real LDA");
  }, 30_000);
});
