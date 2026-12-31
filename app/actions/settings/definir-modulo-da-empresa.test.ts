/**
 * O INTERRUPTOR DA EMPRESA NOS TRÊS MÓDULOS DE TABELA (#5178).
 *
 * Duas coisas não podem falhar em silêncio:
 *
 *  1. LIGAR exige o módulo INSTALADO — `ativa: true` num módulo que a instalação
 *     não tem seria uma promessa sem efeito (as tabelas não existem). DESLIGAR
 *     segue livre, para nenhuma empresa ficar presa com a chave ligada;
 *  2. `settings` é jsonb COMPARTILHADO. `financeiro` guarda também o caixa e
 *     `catalogo` guarda a apresentação e a capacidade do produto: trocar o objeto
 *     inteiro apagaria os irmãos, e o `update({ settings: { honorarios } })`
 *     ingênuo apagaria `branding`, `crm` e o resto. A mescla é NO NÍVEL DA CHAVE.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  loadAuthUser: vi.fn(),
  resolveActiveOrg: vi.fn(),
  mfaEmDivida: vi.fn(),
  createAdminClient: vi.fn(),
  moduloLigado: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.loadAuthUser,
  resolveActiveOrg: mocks.resolveActiveOrg,
  mfaEmDivida: mocks.mfaEmDivida,
}));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));

import { definirModuloDaEmpresa } from "./definir-modulo-da-empresa";

const ORG = "11111111-1111-4111-8111-111111111111";

function adminQueGrava(settings: Record<string, unknown>) {
  const updates: unknown[] = [];
  const admin = {
    from(tabela: string) {
      expect(tabela).toBe("organizations");
      let payload: unknown = null;
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.update = (p: unknown) => {
        payload = p;
        return b;
      };
      b.eq = () => {
        if (payload !== null) {
          updates.push(payload);
          return Promise.resolve({ error: null });
        }
        return b;
      };
      b.maybeSingle = async () => ({ data: { settings }, error: null });
      return b;
    },
  };
  return { admin, updates };
}

let fake: ReturnType<typeof adminQueGrava>;

function mundo(settings: Record<string, unknown> = { crm: { x: 1 } }) {
  fake = adminQueGrava(settings);
  mocks.createAdminClient.mockReturnValue(fake.admin);
  return fake;
}

beforeEach(() => {
  vi.clearAllMocks();
  mundo();
  mocks.loadAuthUser.mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    support: null,
  });
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role: "admin" });
  mocks.mfaEmDivida.mockResolvedValue(false);
  mocks.moduloLigado.mockResolvedValue(true);
});

describe("definirModuloDaEmpresa — o teto é a instalação", () => {
  it("⭐ ligar sem o módulo instalado é recusado, e nada é gravado", async () => {
    mocks.moduloLigado.mockResolvedValue(false);

    expect(await definirModuloDaEmpresa({ capacidade: "comandas", ativa: true })).toEqual({
      ok: false,
      error: "modulo_nao_instalado",
    });
    // O slug consultado é o da INSTALAÇÃO (`financeiro`), não o nome da tela.
    expect(mocks.moduloLigado).toHaveBeenCalledWith(fake.admin, "financeiro");
    expect(fake.updates).toHaveLength(0);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("desligar sem o módulo instalado segue livre", async () => {
    mocks.moduloLigado.mockResolvedValue(false);

    expect(await definirModuloDaEmpresa({ capacidade: "servicos", ativa: false })).toEqual({
      ok: true,
    });
    expect(fake.updates).toEqual([
      { settings: { crm: { x: 1 }, catalogo_servicos: { ativa: false } } },
    ]);
  });

  it("ligar com o módulo instalado grava no slug da instalação, preservando o resto", async () => {
    expect(await definirModuloDaEmpresa({ capacidade: "honorarios", ativa: true })).toEqual({
      ok: true,
    });
    expect(fake.updates).toEqual([{ settings: { crm: { x: 1 }, honorarios: { ativa: true } } }]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "settings.modulo_da_empresa_updated",
        metadata: { capacidade: "honorarios", modulo: "honorarios", ativa: true },
      }),
    );
  });
});

describe("definirModuloDaEmpresa — a mescla é no nível da CHAVE", () => {
  it("desligar Comandas preserva o caixa guardado em `financeiro`", async () => {
    const banco = mundo({ financeiro: { caixa: { fechado: true } }, crm: { x: 1 } });

    expect(await definirModuloDaEmpresa({ capacidade: "comandas", ativa: false })).toEqual({
      ok: true,
    });
    expect(banco.updates).toEqual([
      {
        settings: {
          crm: { x: 1 },
          financeiro: { caixa: { fechado: true }, ativa: false },
        },
      },
    ]);
  });

  it("desligar Serviços não mexe na apresentação do catálogo de produtos", async () => {
    const banco = mundo({ catalogo: { apresentacao: true }, catalogo_servicos: { ativa: true } });

    await definirModuloDaEmpresa({ capacidade: "servicos", ativa: false });
    expect(banco.updates).toEqual([
      {
        settings: {
          catalogo: { apresentacao: true },
          catalogo_servicos: { ativa: false },
        },
      },
    ]);
  });
});

describe("definirModuloDaEmpresa — quem pode", () => {
  it("capacidade fora das três é recusada antes de tocar no banco", async () => {
    expect(
      await definirModuloDaEmpresa({ capacidade: "propostas", ativa: true } as never),
    ).toEqual({ ok: false, error: "validation_failed" });
    expect(fake.updates).toHaveLength(0);
  });

  it("manager não desliga módulo da empresa — é decisão de admin", async () => {
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role: "manager" });
    expect(await definirModuloDaEmpresa({ capacidade: "comandas", ativa: false })).toEqual({
      ok: false,
      error: "forbidden_role",
    });
    expect(fake.updates).toHaveLength(0);
  });
});
