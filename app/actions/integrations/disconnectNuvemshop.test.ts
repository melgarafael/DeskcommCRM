// @vitest-environment node
/**
 * DESCONECTAR PELA TELA APAGA O TOKEN — E TENTA DERRUBAR OS WEBHOOKS ANTES (#7070).
 *
 * O defeito medido: a action só gravava `status='disconnected'`; o
 * `oauth_access_token_encrypted` ficava guardado para sempre, e os webhooks
 * registrados na loja ficavam sem ninguém para removê-los depois do wipe.
 * Este arquivo prova a metade que não pode regredir:
 *   1. o token é lido pelo inventário ANTES do update que o apaga, e o
 *      desligamento recebe a loja inventariada (a ordem entre desligar e
 *      gravar fica livre: as duas atendem à #7070);
 *   2. o update grava o bytea vazio (`"\x"`, a coluna é NOT NULL) e
 *      `oauth_refresh_token_encrypted: null`, como o `store/redact` grava;
 *   3. a desconexão de uma loja sem conexão devolve `not_connected` e não
 *      grava nada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  passos: [] as string[],
  loja: null as { storeId: string; accessToken: string; webhookIds: number[] } | null,
  linha: { id: "int-1" } as unknown,
  updates: [] as Array<Record<string, unknown>>,
  erroDoUpdate: null as { code: string; message: string } | null,
  desfecho: "ok" as "ok" | "falhou" | "nao_se_aplica",
  auditado: [] as Array<Record<string, unknown>>,
  revalidado: [] as string[],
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

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn((path: string) => {
    h.revalidado.push(path);
  }),
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (evento: Record<string, unknown>) => {
    h.auditado.push(evento);
  }),
}));

vi.mock("@/lib/nuvemshop/webhooks-da-loja", () => ({
  inventariarNuvemshop: vi.fn(async () => {
    h.passos.push("nuvemshop.inventario");
    return h.loja;
  }),
  desligarNuvemshop: vi.fn(async () => {
    h.passos.push("nuvemshop.desligar");
    return h.desfecho;
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela !== "tenant_integrations") throw new Error(`tabela inesperada: ${tabela}`);
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: h.linha, error: null });
      b.update = (valores: Record<string, unknown>) => {
        h.passos.push("tenant_integrations.update");
        h.updates.push(valores);
        return b;
      };
      b.then = (r: (v: unknown) => unknown) =>
        Promise.resolve({ data: null, error: h.erroDoUpdate }).then(r);
      return b;
    },
  }),
}));

import { desligarNuvemshop } from "@/lib/nuvemshop/webhooks-da-loja";
import { disconnectNuvemshop } from "./disconnectNuvemshop";

describe("disconnectNuvemshop", () => {
  beforeEach(() => {
    h.passos.length = 0;
    h.loja = { storeId: "9", accessToken: "tok", webhookIds: [77] };
    h.linha = { id: "int-1" };
    h.updates.length = 0;
    h.erroDoUpdate = null;
    h.desfecho = "ok";
    vi.mocked(desligarNuvemshop).mockClear();
    h.auditado.length = 0;
    h.revalidado.length = 0;
  });

  it("lê o token no inventário antes do update que o apaga, e desliga a loja inventariada", async () => {
    const loja = h.loja;
    const resultado = await disconnectNuvemshop();

    expect(resultado).toEqual({ ok: true });
    const inventario = h.passos.indexOf("nuvemshop.inventario");
    const update = h.passos.indexOf("tenant_integrations.update");
    expect(inventario).toBeGreaterThanOrEqual(0);
    expect(update).toBeGreaterThan(inventario);
    expect(desligarNuvemshop).toHaveBeenCalledWith("org-1", loja);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toEqual({
      status: "disconnected",
      status_reason: "user_disconnected",
      oauth_access_token_encrypted: "\\x",
      oauth_refresh_token_encrypted: null,
    });
    expect(h.auditado).toEqual([
      expect.objectContaining({
        action: "nuvemshop.disconnected",
        organizationId: "org-1",
        resourceId: "int-1",
      }),
    ]);
    expect(h.revalidado).toEqual(["/app/integrations/nuvemshop"]);
  });

  it("sem loja para derrubar, a desconexão segue", async () => {
    h.loja = null;

    const resultado = await disconnectNuvemshop();

    expect(resultado).toEqual({ ok: true });
    expect(h.updates[0]).toMatchObject({ status: "disconnected" });
  });

  it("a falha do desligamento dos webhooks não recusa a desconexão", async () => {
    h.desfecho = "falhou";

    const resultado = await disconnectNuvemshop();

    expect(resultado).toEqual({ ok: true });
    expect(desligarNuvemshop).toHaveBeenCalledTimes(1);
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({
      status: "disconnected",
      oauth_access_token_encrypted: "\\x",
      oauth_refresh_token_encrypted: null,
    });
    expect(h.auditado).toHaveLength(1);
  });

  it("sem conexão devolve not_connected e não grava nada", async () => {
    h.linha = null;

    const resultado = await disconnectNuvemshop();

    expect(resultado).toEqual({ ok: false, error: "not_connected" });
    expect(h.passos).toEqual([]);
    expect(h.updates).toHaveLength(0);
    expect(h.auditado).toHaveLength(0);
  });

  it("erro do update devolve db_error", async () => {
    h.erroDoUpdate = { code: "23503", message: "fk" };

    const resultado = await disconnectNuvemshop();

    expect(resultado).toEqual({ ok: false, error: "db_error" });
    expect(h.auditado).toHaveLength(0);
  });
});
