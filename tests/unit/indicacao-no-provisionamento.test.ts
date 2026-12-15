import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso, type BancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  banco: undefined as unknown as BancoFalso,
  audit: vi.fn(),
  warn: vi.fn(),
  atribuirIndicacao: vi.fn(),
  moduloLigado: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: h.moduloLigado }));
vi.mock("@/lib/cobranca/indicacao", () => ({ atribuirIndicacao: h.atribuirIndicacao }));

import { ensureTenantForUser } from "@/lib/auth/provision";

const U = "44444444-4444-4444-8444-444444444444";
const NOVA = "55555555-5555-4555-8555-555555555555";

const user = () => ({
  id: U,
  email: "indicada@example.test",
  user_metadata: {
    org_name: "Empresa que chegou pelo link",
    indicacao_codigo: "IND0B7C1F2E11",
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  h.moduloLigado.mockResolvedValue(false);
  h.atribuirIndicacao.mockResolvedValue({ ok: true });
  h.banco = bancoFalso((c) => {
    if (c.tabela === "user_organizations" && c.passos.some((p) => p.metodo === "select")) return { data: null };
    if (c.tabela === "organizations" && c.passos.some((p) => p.metodo === "insert")) {
      return { data: { id: NOVA, slug: "empresa-indicada" } };
    }
    return { data: null };
  });
});

describe("provisionamento — a indicação só vale com o módulo de cobrança ligado", () => {
  it("com a cobrança DESLIGADA, a empresa nasce sem atribuição de indicação", async () => {
    await ensureTenantForUser(user());

    expect(h.atribuirIndicacao).not.toHaveBeenCalled();
  });

  it("com a cobrança LIGADA, a indicação é atribuída à empresa nova", async () => {
    h.moduloLigado.mockResolvedValue(true);

    await ensureTenantForUser(user());

    expect(h.atribuirIndicacao).toHaveBeenCalledWith(h.banco.cliente, {
      codigo: "IND0B7C1F2E11",
      organizacaoId: NOVA,
    });
  });

  it("sem código de indicação no cadastro, nem consulta o módulo", async () => {
    await ensureTenantForUser({ ...user(), user_metadata: { org_name: "Empresa sem link" } });

    expect(h.moduloLigado).not.toHaveBeenCalled();
    expect(h.atribuirIndicacao).not.toHaveBeenCalled();
  });
});
