/**
 * O SERVIÇO COMPATÍVEL COM OPENAI NO MATERIAL EXIGE A CHAVE (#6883).
 *
 * Nos pontos de embedding, o endereço do serviço mora na credencial `custom`.
 * Gravar a escolha SEM credencial deixava a tela anunciando o serviço
 * compatível enquanto o motor seguia na escada — a chave automática que a
 * pessoa quis deixar de usar. A porta de escrita recusa, como já recusava a
 * transcrição sem endereço (#4713).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/ai/pontos/provedores-oferecidos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  provedorDesligadoNaInstalacao: async () => false,
}));

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const CRED_ID = "33333333-3333-4333-8333-333333333333";

let gravado: Record<string, unknown> | null = null;

function banco() {
  return {
    from(tabela: string) {
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        is: () => consulta,
        upsert: (linha: Record<string, unknown>) => {
          gravado = linha;
          return consulta;
        },
        maybeSingle: async () => {
          if (tabela === "ai_provider_credentials") return { data: { id: CRED_ID, provider: "custom" }, error: null };
          if (tabela === "ai_purpose_bindings") return { data: { id: "b1", ...gravado }, error: null };
          return { data: null, error: null };
        },
      };
      return consulta;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => banco() }));

import { PUT } from "@/app/api/v1/ai/providers/route";

function put(corpo: Record<string, unknown>) {
  return PUT(
    new NextRequest("http://localhost/api/v1/ai/providers", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  gravado = null;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "actor", idioma: "pt-BR" },
    org: { orgId: ORG_ID, role: "admin" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
});

describe("PUT /api/v1/ai/providers — serviço compatível nos pontos de embedding", () => {
  for (const purpose of ["embedding_indexar", "embedding_consultar"]) {
    it(`${purpose}: sem chave, recusa com escolha_incompleta e não grava`, async () => {
      const res = await put({ purpose, provider: "custom", model_id: "text-embedding-3-small", credential_id: null });
      expect(res.status).toBe(422);
      const json = (await res.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("escolha_incompleta");
      expect(json.error.message).toContain("Credenciais");
      expect(gravado, "a escolha incompleta chegou ao banco").toBeNull();
    });

    it(`${purpose}: com a chave personalizada, grava a escolha (controle)`, async () => {
      const res = await put({ purpose, provider: "custom", model_id: "text-embedding-3-small", credential_id: CRED_ID });
      expect(res.status).toBe(200);
      expect(gravado).toMatchObject({ purpose, provider: "custom", credential_id: CRED_ID });
    });
  }

  it("'Automático' segue gravando sem chave — a guarda é só do serviço compatível", async () => {
    const res = await put({ purpose: "embedding_indexar", provider: "openai", model_id: "text-embedding-3-small" });
    expect(res.status).toBe(200);
    expect(gravado).toMatchObject({ provider: "openai", credential_id: null });
  });
});
