/** A rota que liga o encerramento por inatividade: quem pode, o que grava e o que preserva. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  papel: vi.fn(),
  suporte: vi.fn(),
  audit: vi.fn(),
  gravado: vi.fn(),
  leitura: { data: null as unknown, error: null as { message: string } | null },
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.suporte }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => m.leitura }) }),
      update: (valores: unknown) => ({
        eq: async (coluna: string, id: string) => {
          m.gravado(valores, coluna, id);
          return { error: null };
        },
      }),
    }),
  }),
}));

import { GET, PATCH } from "@/app/api/v1/settings/encerramento-por-inatividade/route";

const LIGADO_EM = "2027-01-01T10:00:00.000Z";
const gravar = (corpo: unknown) =>
  PATCH(new NextRequest("http://localhost/x", { method: "PATCH", body: JSON.stringify(corpo) }));

beforeEach(() => {
  vi.clearAllMocks();
  m.suporte.mockResolvedValue(null);
  m.papel.mockResolvedValue({ ok: true, user: { id: "u", idioma: "pt-BR" }, org: { orgId: "org" } });
  m.leitura = { data: { settings: { routing: { mode: "manual" } } }, error: null };
});

describe("settings/encerramento-por-inatividade", () => {
  it("GET sem nada gravado devolve desligado, e exige manager", async () => {
    const res = await GET();
    expect((await res.json()).data).toEqual({ ativo: false, minutos: 30, ligado_em: null });
    expect(m.papel).toHaveBeenCalledWith("manager", expect.anything());
  });

  it("PATCH exige admin, preserva o resto do settings, carimba `ligado_em` e audita", async () => {
    const res = await gravar({ ativo: true, minutos: 15 });
    expect(res.status).toBe(200);
    expect(m.papel).toHaveBeenCalledWith("admin", expect.anything());
    const bloco = { ativo: true, minutos: 15, ligado_em: expect.any(String) };
    expect(m.gravado).toHaveBeenCalledWith(
      { settings: { routing: { mode: "manual" }, encerramento_por_inatividade: bloco } },
      "id",
      "org",
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "settings.inactivity_close_updated", organizationId: "org", metadata: bloco }),
    );
  });

  it("mudar só o prazo não reinicia `ligado_em`", async () => {
    m.leitura.data = {
      settings: { encerramento_por_inatividade: { ativo: true, minutos: 30, ligado_em: LIGADO_EM } },
    };
    expect((await (await gravar({ ativo: true, minutos: 60 })).json()).data.ligado_em).toBe(LIGADO_EM);
  });

  it.each([{ ativo: true, minutos: 4 }, { ativo: true, minutos: 30, ligado_em: LIGADO_EM }, null])(
    "corpo inválido %j: 422 e nada gravado",
    async (corpo) => {
      expect((await gravar(corpo)).status).toBe(422);
      expect(m.gravado).not.toHaveBeenCalled();
    },
  );

  it("leitura que falhou não grava por cima do settings", async () => {
    m.leitura = { data: null, error: { message: "fora do ar" } };
    expect((await gravar({ ativo: true, minutos: 30 })).status).toBe(500);
    expect(m.gravado).not.toHaveBeenCalled();
  });

  it("sem papel ou em suporte somente leitura, nada é gravado", async () => {
    m.papel.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await gravar({ ativo: true, minutos: 30 })).status).toBe(403);
    m.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await gravar({ ativo: true, minutos: 30 })).status).toBe(403);
    expect(m.gravado).not.toHaveBeenCalled();
  });
});
