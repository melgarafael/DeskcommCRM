import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireRole: vi.fn(), client: vi.fn(), pdf: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/propostas/html/pdf-do-html", () => ({ gerarPdfDoHtml: mocks.pdf }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/propostas/data-no-fuso", () => ({ fusoDaOrganizacao: vi.fn(async () => "America/Sao_Paulo"), somarDiasNoFuso: vi.fn(() => "2026-12-20"), dataIsoNoFuso: vi.fn(() => "2026-12-10") }));
vi.mock("@/lib/propostas/padroes-da-organizacao", () => ({ buscarPadroesDaOrganizacao: vi.fn(async () => ({ defaultValidDays: 10 })) }));
vi.mock("@/lib/propostas/documento/negocio-do-documento", () => ({ lerNegocioDoDocumento: vi.fn(async () => ({ dados: { titulo: "Casa" } })) }));

import { POST } from "./route";
const ID = "11111111-1111-4111-8111-111111111111";
const req = (layout_html: string) => new NextRequest("http://localhost/api/v1/proposals/previa-html", {
  method: "POST", body: JSON.stringify({ lead_id: ID, layout_html }),
});
function banco(existe = true) {
  const filtros: Array<[string, unknown]> = [];
  const from = vi.fn((tabela: string) => {
    const cadeia = {
      select: () => cadeia,
      eq: (campo: string, valor: unknown) => { filtros.push([campo, valor]); return cadeia; },
      order: () => cadeia, limit: () => cadeia,
      maybeSingle: async () => ({ data: tabela === "crm_leads" ? (existe ? { id: ID, contact_id: "contato" } : null) : tabela === "contacts" ? { name: "Maria", display_name: null } : null, error: null }),
    };
    return cadeia;
  });
  return { from, filtros };
}

describe("prévia HTML com negócio", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireRole.mockResolvedValue({ ok: true, org: { orgId: "org-1" }, user: { idioma: "pt-BR" } });
    mocks.pdf.mockResolvedValue(Buffer.from("%PDF"));
  });
  it("preenche o contato e o negócio sem gravar e responde PDF", async () => {
    const db = banco(); mocks.client.mockResolvedValue(db);
    const res = await POST(req("<p>{{client.name}} — {{lead.titulo}}</p>"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(mocks.pdf).toHaveBeenCalledWith(expect.stringContaining("Maria"));
    expect(mocks.pdf).toHaveBeenCalledWith(expect.stringContaining("Casa"));
    expect(db.filtros).toContainEqual(["organization_id", "org-1"]);
  });
  it("recusa HTML inseguro e não abre o banco", async () => {
    expect((await POST(req("<script>alert(1)</script>"))).status).toBe(422);
    expect(mocks.client).not.toHaveBeenCalled();
  });
  it("não consulta dados de um negócio inacessível", async () => {
    mocks.client.mockResolvedValue(banco(false));
    expect((await POST(req("<p>Olá</p>"))).status).toBe(404);
    expect(mocks.pdf).not.toHaveBeenCalled();
  });
});
