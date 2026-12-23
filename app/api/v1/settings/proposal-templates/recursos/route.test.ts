// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as RecursosDoLayout from "@/lib/propostas/html/recursos";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), support: vi.fn(), guardar: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.auth }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.support }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({ marcador: "admin" })) }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/propostas/html/recursos", async (original) => ({ ...await original<typeof RecursosDoLayout>(), guardarImagensDoLayout: mocks.guardar }));
import { POST } from "./route";
import { RecursoDoLayoutInvalido } from "@/lib/propostas/html/recursos";
function requisicao() {
  const form = new FormData();
  form.set("layout_html", '<img src="logo.png">');
  form.append("imagens", new File(["png"], "logo.png"));
  form.set("organization_id", "org-atacante");
  return new NextRequest("http://localhost/api/v1/settings/proposal-templates/recursos", { method: "POST", body: form });
}
describe("imagens do layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.support.mockResolvedValue(null);
    mocks.auth.mockResolvedValue({ ok: true, org: { orgId: "org-sessao" }, user: { id: "usuario", idioma: "pt-BR" } });
    mocks.guardar.mockResolvedValue('<img src="cid:imagem.png">');
  });
  it("usa a organização da sessão, devolve HTML e audita o upload", async () => {
    const resposta = await POST(requisicao());
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data.layout_html).toContain("cid:");
    expect(mocks.guardar).toHaveBeenCalledWith({ marcador: "admin" }, "org-sessao", '<img src="logo.png">', expect.any(Array));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "proposal_template.resources_uploaded", organizationId: "org-sessao" }));
    expect(resposta.headers.get("x-request-id")).toBeTruthy();
  });
  it("nega suporte somente leitura antes de ler o corpo ou escrever", async () => {
    mocks.support.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await POST(requisicao())).status).toBe(403);
    expect(mocks.guardar).not.toHaveBeenCalled();
  });
  it("nega papel insuficiente", async () => {
    mocks.auth.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await POST(requisicao())).status).toBe(403);
    expect(mocks.guardar).not.toHaveBeenCalled();
  });
  it("recusa tamanho declarado acima do envelope permitido", async () => {
    const req = new NextRequest("http://localhost", { method: "POST", body: "x", headers: { "content-length": String(9 * 1024 * 1024) } });
    expect((await POST(req)).status).toBe(413);
    expect(mocks.guardar).not.toHaveBeenCalled();
  });
  it("expõe erro de validação sem auditar sucesso", async () => {
    mocks.guardar.mockRejectedValueOnce(new RecursoDoLayoutInvalido("Imagem do layout inválida."));
    expect((await POST(requisicao())).status).toBe(422);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it("trata erro de storage sem vazar o detalhe interno", async () => {
    mocks.guardar.mockRejectedValueOnce(new Error("segredo-do-storage"));
    const res = await POST(requisicao());
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("segredo-do-storage");
  });
});
