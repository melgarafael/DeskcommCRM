import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  admin: vi.fn(),
  modulo: vi.fn(),
  rate: vi.fn(),
  host: vi.fn(),
  pool: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: deps.modulo }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: deps.rate }));
vi.mock("@/lib/external-db/guardas", () => ({ validarHostDeBanco: deps.host }));
vi.mock("@/lib/external-db/conexao", () => ({ fecharPool: deps.pool }));
vi.mock("@/lib/external-db/credenciais", () => ({
  cifrarSenha: () => ({ password_encrypted: "\\x01", password_iv: "\\x02", password_tag: "\\x03" }),
}));

import { PATCH } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "c-1";

const selecionadas: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  selecionadas.length = 0;
  deps.modulo.mockResolvedValue(true);
  deps.support.mockResolvedValue(null);
  deps.rate.mockResolvedValue({ allowed: true });
  deps.host.mockResolvedValue({ ok: true, enderecos: ["10.0.0.5"] });
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: "u-1", idioma: "pt-BR" },
    org: { orgId: ORG, role: "admin" },
  });
});

describe("PATCH /api/v1/external-db/connections/:id", () => {
  it("a escrita volta da TABELA BASE: o select do update não pede a coluna calculada sources_count", async () => {
    deps.admin.mockReturnValue({
      from: () => ({
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            eq: () => ({
              select: (colunas: string) => {
                selecionadas.push(colunas);
                return { maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) };
              },
            }),
          }),
        }),
      }),
    });

    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "Nome novo" }),
      }),
      { params: Promise.resolve({ id: ID }) },
    );

    expect(res.status).toBe(200);
    // Sem isto, pedir sources_count na tabela base quebrava com 42703 e a rota devolvia 500.
    expect(selecionadas.join(",")).not.toContain("sources_count");
    expect(selecionadas.join(",")).toContain("id");
    expect(selecionadas.join(",")).toContain("source_mode");
    expect(selecionadas.join(",")).toContain("db_type");
  });

  function adminComMotor(dbType: string) {
    const atualizacoes: Array<Record<string, unknown>> = [];
    deps.admin.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { db_type: dbType }, error: null }) }) }),
        }),
        update: (patch: Record<string, unknown>) => {
          atualizacoes.push(patch);
          return {
            eq: () => ({
              eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: ID, ...patch }, error: null }) }) }),
            }),
          };
        },
      }),
    });
    return atualizacoes;
  }

  function editar(body: Record<string, unknown>) {
    return PATCH(
      new NextRequest(`http://localhost/api/v1/external-db/connections/${ID}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
  }

  it("conexão Oracle gravada: service name fora do vocabulário é 422 e nada é gravado", async () => {
    const atualizacoes = adminComMotor("oracle");
    const res = await editar({ database_name: "ORCL?x" });
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.details.fieldErrors.database_name[0]).toContain("service name");
    expect(atualizacoes).toHaveLength(0);
  });

  it("conexão PostgreSQL gravada: o mesmo nome passa (a regra é do motor gravado)", async () => {
    const atualizacoes = adminComMotor("postgres");
    const res = await editar({ database_name: "ORCL?x" });
    expect(res.status).toBe(200);
    expect(atualizacoes).toHaveLength(1);
  });

  it("loja pela chave: trocar a chave pede o par inteiro, e username guarda só o fim dela", async () => {
    const atualizacoes = adminComMotor("woocommerce_api");
    expect((await editar({ password: "cs_0123456789" })).status).toBe(422);
    expect((await editar({ database_name: "/../wp-admin" })).status).toBe(422);
    // Pasta sem barra passa na regra do Oracle: o motor tem de ser lido mesmo assim.
    expect((await editar({ database_name: "wp-admin" })).status).toBe(422);
    // O endereço passa pela mesma régua de domínio do cadastro.
    expect((await editar({ host: "loja exemplo" })).status).toBe(422);
    expect(atualizacoes).toHaveLength(0);

    const res = await editar({ username: "ck_0123456789", password: "cs_0123456789" });
    expect(res.status).toBe(200);
    expect(atualizacoes[0]).toMatchObject({ username: "…3456789", password_encrypted: "\\x01" });
    expect(JSON.stringify(atualizacoes)).not.toContain("cs_");
  });
});
