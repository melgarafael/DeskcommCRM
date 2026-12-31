import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";

function request(display_name: string) {
  return new NextRequest(`http://localhost/api/v1/channel-sessions/${CANAL}/name`, {
    method: "PATCH",
    body: JSON.stringify({ display_name }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "33333333-3333-4333-8333-333333333333" },
    org: { orgId: ORG, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
});

describe("PATCH …/channel-sessions/[id]/name", () => {
  it("grava o nome somente dentro da organização ativa e audita a troca", async () => {
    const calls: Array<[string, unknown]> = [];
    // Filtros da GRAVAÇÃO à parte: o `.eq` da leitura não pode responder pelo update.
    const filtrosDoUpdate: Array<[string, unknown]> = [];
    let mode: "read" | "update" = "read";
    const builder: Record<string, unknown> = {
      select: () => builder,
      update: (value: unknown) => {
        mode = "update";
        calls.push(["update", value]);
        return builder;
      },
      eq: (column: string, value: unknown) => {
        calls.push([column, value]);
        if (mode === "update") filtrosDoUpdate.push([column, value]);
        return builder;
      },
      is: () => builder,
      maybeSingle: async () =>
        mode === "read"
          ? { data: { display_name: "Antigo" }, error: null }
          : { data: { id: CANAL, display_name: "WA | 6592" }, error: null },
    };
    vi.mocked(createAdminClient).mockReturnValue({ from: () => builder } as never);

    const response = await PATCH(request("  WA | 6592  "), {
      params: Promise.resolve({ id: CANAL }),
    });

    expect(response.status).toBe(200);
    expect(calls).toContainEqual(["organization_id", ORG]);
    expect(filtrosDoUpdate).toContainEqual(["organization_id", ORG]);
    expect(calls).toContainEqual(["update", { display_name: "WA | 6592" }]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.renamed",
        organizationId: ORG,
        resourceId: CANAL,
      }),
    );
  });

  it("recusa nome vazio antes de tocar no banco", async () => {
    const response = await PATCH(request("   "), { params: Promise.resolve({ id: CANAL }) });
    expect(response.status).toBe(422);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  // ─── #5469: a cor escolhida do número ──────────────────────────────────────
  function pedido(body: unknown) {
    return new NextRequest(`http://localhost/api/v1/channel-sessions/${CANAL}/name`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  /** Builder mínimo cuja leitura devolve o estado atual do canal. */
  function bancoCom(estado: { display_name: string | null; label_color: string | null }) {
    const updates: unknown[] = [];
    // O banco de mentira APLICA o update: o `select` do retorno tem de devolver
    // o estado DEPOIS da escrita, como o Postgres. Devolver o estado anterior
    // faria a auditoria mentir e o teste passaria com o metadado errado.
    const atual: { display_name: string | null; label_color: string | null } = { ...estado };
    let mode: "read" | "update" = "read";
    const builder: Record<string, unknown> = {
      select: () => builder,
      update: (value: { display_name?: string | null; label_color?: string | null }) => {
        mode = "update";
        updates.push(value);
        if (value.display_name !== undefined) atual.display_name = value.display_name;
        if (value.label_color !== undefined) atual.label_color = value.label_color;
        return builder;
      },
      eq: () => builder,
      is: () => builder,
      maybeSingle: async () =>
        mode === "read" ? { data: estado, error: null } : { data: { id: CANAL, ...atual }, error: null },
    };
    vi.mocked(createAdminClient).mockReturnValue({ from: () => builder } as never);
    return updates;
  }

  it("grava a cor da paleta e audita como `channel.recolored`", async () => {
    const updates = bancoCom({ display_name: "WA | 6592", label_color: null });

    const response = await PATCH(pedido({ label_color: "#cf3716" }), {
      params: Promise.resolve({ id: CANAL }),
    });

    expect(response.status).toBe(200);
    // Só a cor muda: o nome não é reescrito.
    expect(updates).toEqual([{ label_color: "#cf3716" }]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.recolored",
        resourceId: CANAL,
        metadata: expect.objectContaining({
          previous_label_color: null,
          label_color: "#cf3716",
        }),
      }),
    );
  });

  it("`label_color: null` devolve o número à cor derivada", async () => {
    const updates = bancoCom({ display_name: "WA | 6592", label_color: "#cf3716" });

    const response = await PATCH(pedido({ label_color: null }), {
      params: Promise.resolve({ id: CANAL }),
    });

    expect(response.status).toBe(200);
    expect(updates).toEqual([{ label_color: null }]);
  });

  it("recusa cor fora da paleta antes de tocar no banco", async () => {
    const response = await PATCH(pedido({ label_color: "#ff00ff" }), {
      params: Promise.resolve({ id: CANAL }),
    });

    expect(response.status).toBe(422);
    // A régua é a paleta medida: hex válido mas fora dela recriaria, por
    // instalação, o contraste que a #2373 consertou.
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("recusa corpo sem nome e sem cor", async () => {
    const response = await PATCH(pedido({}), { params: Promise.resolve({ id: CANAL }) });
    expect(response.status).toBe(422);
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("banco sem a coluna: renomear continua, escolher cor é recusado com o motivo", async () => {
    // Código subiu antes da migration 9665: o `select` com a coluna volta 42703.
    const builder: Record<string, unknown> = {
      select: (colunas: string) => {
        if (colunas.includes("label_color"))
          return {
            eq: () => ({
              eq: () => ({
                is: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: {
                      code: "42703",
                      message: "column channel_sessions_1.label_color does not exist",
                    },
                  }),
                }),
              }),
            }),
          };
        const semCor: Record<string, unknown> = {
          eq: () => semCor,
          is: () => semCor,
          maybeSingle: async () => ({ data: { display_name: "Antigo" }, error: null }),
        };
        return semCor;
      },
      update: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
            }),
          }),
        }),
      }),
    };
    vi.mocked(createAdminClient).mockReturnValue({ from: () => builder } as never);

    const comCor = await PATCH(pedido({ label_color: "#cf3716" }), {
      params: Promise.resolve({ id: CANAL }),
    });
    expect(comCor.status).toBe(503);
    const corpo = (await comCor.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("schema_outdated");
    expect(corpo.error.message).toContain("migrations");
  });
});
