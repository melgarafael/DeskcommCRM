import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG_ID = "22222222-2222-4222-8222-222222222222";

let gravado: Record<string, unknown> | null = null;
let filtroDoCas: string | null = null;

function banco({ settings, erroNaLeitura = false, outroGravou = false }: {
  settings: Record<string, unknown> | null;
  erroNaLeitura?: boolean;
  outroGravou?: boolean;
}) {
  const escrita = {
    eq: () => escrita,
    is: () => escrita,
    filter: (_c: string, _o: string, valor: string) => {
      filtroDoCas = valor;
      return escrita;
    },
    select: () => escrita,
    maybeSingle: async () => {
      if (outroGravou) gravado = null;
      return { data: outroGravou ? null : { settings: gravado }, error: null };
    },
  };
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            erroNaLeitura
              ? { data: null, error: { message: "fora do ar" } }
              : { data: { settings }, error: null },
        }),
      }),
      update: (linha: { settings: Record<string, unknown> }) => {
        gravado = linha.settings;
        return escrita;
      },
    }),
  };
}

async function patch(corpo: unknown): Promise<Response> {
  const { PATCH } = await import("./route");
  return PATCH(
    new NextRequest("http://localhost/api/v1/settings/assistente-do-crm", {
      method: "PATCH",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloLigado).mockResolvedValue(true);
  gravado = null;
  filtroDoCas = null;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "u1", idioma: "pt-BR" },
    org: { orgId: ORG_ID },
  } as never);
});


describe("chave do assistente por empresa", () => {
  const corpo = { enabled: true, organizacao_da_aba: ORG_ID };
  it("confere a gravação e preserva outras configurações", async () => {
    const settings = { proposals: { enabled: true } };
    vi.mocked(createAdminClient).mockReturnValue(banco({ settings }) as never);
    const resposta = await patch(corpo);
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toEqual({ enabled: true });
    expect(filtroDoCas).toBe(JSON.stringify(settings));
    expect(gravado).toEqual({ ...settings, assistente_do_crm: { enabled: true } });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG_ID, action: "assistant.enabled_changed" }));
  });
  it("recusa empresa trocada, módulo ausente e configuração concorrente", async () => {
    vi.mocked(createAdminClient).mockReturnValue(banco({ settings: {}, outroGravou: true }) as never);
    expect((await patch({ ...corpo, organizacao_da_aba: "33333333-3333-4333-8333-333333333333" })).status).toBe(409);
    vi.mocked(moduloLigado).mockResolvedValueOnce(false);
    expect((await patch(corpo)).status).toBe(404);
    expect((await patch(corpo)).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });
  it("exige administrador e um valor booleano", async () => {
    expect((await patch({ ...corpo, enabled: "true" })).status).toBe(422);
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) } as never);
    expect((await patch(corpo)).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith("admin", expect.objectContaining({ resource: "organizations" }));
    expect(audit).not.toHaveBeenCalled();
  });
});
