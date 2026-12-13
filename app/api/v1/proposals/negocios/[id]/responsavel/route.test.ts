import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireRole: vi.fn(), sessao: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/propostas/porta", () => ({ sePropostasDesligadas: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.sessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (texto: string) => texto }));

import { GET } from "./route";

const ID = "11111111-1111-4111-8111-111111111111";
function banco(data: unknown) {
  const cadeia = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(async () => ({ data, error: null })) };
  cadeia.select.mockReturnValue(cadeia);
  cadeia.eq.mockReturnValue(cadeia);
  return { from: vi.fn(() => cadeia), cadeia };
}
const chamar = () => GET(new NextRequest(`http://localhost/api/v1/proposals/negocios/${ID}/responsavel`), { params: Promise.resolve({ id: ID }) });

describe("telefone do responsável na criação de proposta", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireRole.mockResolvedValue({ ok: true, org: { orgId: "org-1" }, user: { idioma: "pt-BR" } });
  });

  it("informa a falta do telefone sem expor dados de outra organização", async () => {
    const sessao = banco({ owner_user_id: "usuario-1" });
    const admin = banco({ whatsapp_e164: null });
    mocks.sessao.mockResolvedValue(sessao);
    mocks.admin.mockReturnValue(admin);
    const resposta = await chamar();
    expect((await resposta.json()).data).toEqual({ situacao: "sem_telefone" });
    expect(admin.cadeia.eq).toHaveBeenCalledWith("organization_id", "org-1");
    expect(admin.cadeia.eq).toHaveBeenCalledWith("user_id", "usuario-1");
  });

  it("não consulta o telefone se o negócio não for visível pela sessão", async () => {
    mocks.sessao.mockResolvedValue(banco(null));
    expect((await chamar()).status).toBe(404);
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("não devolve o número quando está cadastrado", async () => {
    mocks.sessao.mockResolvedValue(banco({ owner_user_id: "usuario-1" }));
    mocks.admin.mockReturnValue(banco({ whatsapp_e164: "+5511999999999" }));
    expect((await (await chamar()).json()).data).toEqual({ situacao: "ok" });
  });
});
