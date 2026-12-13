// @vitest-environment node
/**
 * O SEGREDO DA LOJA INTEGRADA VAI CIFRADO — OU O SAVE RECUSA (#5315).
 *
 * O defeito medido: não existia tela nem action de conexão; a integração só
 * podia nascer por UPDATE direto no banco. Este arquivo prova a metade que não
 * pode regredir:
 *   1. a action chama `fn_encrypt_oauth` com o segredo em claro e grava o
 *      ciphertext, nunca o valor digitado;
 *   2. cifra indisponível = `cifra_indisponivel` e NADA é gravado (falha
 *      fechada, nunca texto puro);
 *   3. módulo desligado = recusa antes de cifrar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ligado: true,
  cifra: "\\xcifrado" as string | null,
  rpcs: [] as Array<{ nome: string; args: Record<string, unknown> }>,
  upserts: [] as Array<{ valores: Record<string, unknown>; opcoes: Record<string, unknown> }>,
  auditado: [] as Array<Record<string, unknown>>,
  erroDoUpsert: null as { code: string; message: string } | null,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({
    id: "user-1",
    support: null,
    is_platform_admin: false,
    platform_admin_scope: null,
    locale: "pt-BR",
  })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: "org-1", role: "admin" })),
  mfaEmDivida: vi.fn(async () => false),
}));

vi.mock("@/lib/auth/pode-administrar-empresa", () => ({
  podeAdministrarEmpresa: vi.fn(() => true),
}));

vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: vi.fn(() => false) }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-request-id": "req-1" }),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (evento: Record<string, unknown>) => {
    h.auditado.push(evento);
  }),
}));

vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return {
    ...original,
    moduloLigado: vi.fn(async (_db: unknown, modulo: string) => {
      expect(modulo).toBe("loja_integrada");
      return h.ligado;
    }),
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string, args: Record<string, unknown>) => {
      h.rpcs.push({ nome, args });
      if (nome === "fn_encrypt_oauth") {
        return h.cifra === null
          ? { data: null, error: { message: "GUC app.nuvemshop_oauth_key ausente" } }
          : { data: h.cifra, error: null };
      }
      return { data: null, error: null };
    },
    from(tabela: string) {
      if (tabela !== "tenant_integrations") throw new Error(`tabela inesperada: ${tabela}`);
      const consulta = {
        upsert(valores: Record<string, unknown>, opcoes: Record<string, unknown>) {
          h.upserts.push({ valores, opcoes });
          return consulta;
        },
        select: () => consulta,
        maybeSingle: async () =>
          h.erroDoUpsert
            ? { data: null, error: h.erroDoUpsert }
            : { data: { id: "integracao-1" }, error: null },
      };
      return consulta;
    },
  }),
}));

import { saveLojaIntegradaConnection } from "@/app/actions/integrations/saveLojaIntegradaConnection";

const SEGREDO = "segredo-da-loja-integrada-0001";

beforeEach(() => {
  h.ligado = true;
  h.cifra = "\\xcifrado";
  h.rpcs = [];
  h.upserts = [];
  h.auditado = [];
  h.erroDoUpsert = null;
});

describe("saveLojaIntegradaConnection", () => {
  it("cifra o segredo com fn_encrypt_oauth e grava só o ciphertext", async () => {
    const r = await saveLojaIntegradaConnection({ store_id: "12345", secret: SEGREDO });

    expect(r).toEqual({ ok: true });
    expect(h.rpcs).toContainEqual({
      nome: "fn_encrypt_oauth",
      args: { plaintext: SEGREDO },
    });
    expect(h.upserts).toHaveLength(1);
    const { valores, opcoes } = h.upserts[0]!;
    expect(opcoes.onConflict).toBe("organization_id,provider");
    expect(valores).toMatchObject({
      organization_id: "org-1",
      provider: "loja_integrada",
      webhook_secret_encrypted: "\\xcifrado",
      store_metadata: { store_id: "12345" },
      status: "healthy",
    });
    expect(JSON.stringify(valores)).not.toContain(SEGREDO);
    expect(h.auditado[0]).toMatchObject({
      action: "loja_integrada.connected",
      organizationId: "org-1",
      metadata: { store_id: "12345", segredo_trocado: true },
    });
  });

  it("cifra indisponível recusa e NÃO grava nada", async () => {
    h.cifra = null;

    const r = await saveLojaIntegradaConnection({ store_id: "12345", secret: SEGREDO });

    expect(r).toEqual({ ok: false, error: "cifra_indisponivel" });
    expect(h.upserts).toHaveLength(0);
  });

  it("módulo desligado recusa antes de cifrar", async () => {
    h.ligado = false;

    const r = await saveLojaIntegradaConnection({ store_id: "12345", secret: SEGREDO });

    expect(r).toEqual({ ok: false, error: "modulo_desligado" });
    expect(h.rpcs).toHaveLength(0);
    expect(h.upserts).toHaveLength(0);
  });

  it("chave da loja já usada por outra empresa devolve erro próprio e não audita", async () => {
    h.erroDoUpsert = {
      code: "23505",
      message:
        'duplicate key value violates unique constraint "tenant_integrations_loja_integrada_store_key"',
    };

    const r = await saveLojaIntegradaConnection({ store_id: "12345", secret: SEGREDO });

    expect(r).toEqual({ ok: false, error: "loja_ja_conectada" });
    expect(h.auditado).toHaveLength(0);
  });

  it("chave da loja que não é número não passa da validação", async () => {
    const r = await saveLojaIntegradaConnection({ store_id: "loja-maria", secret: SEGREDO });

    expect(r).toMatchObject({ ok: false, error: "validation_failed" });
    expect(h.rpcs).toHaveLength(0);
  });
});
