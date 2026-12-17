import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ moduloLigado: vi.fn() }));

vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: deps.moduloLigado }));

import {
  linkDePagamentoInstalado,
  pagamentoNaConversaLigado,
} from "@/lib/pagamentos/modulo";
import { pagamentoNaConversaAtivoNaEmpresa } from "@/lib/schemas/settings";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";

function bancoDaOrg(linha: { settings: unknown; status: string | null } | null): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: linha, error: null }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a chave da empresa do pagamento na conversa", () => {
  it("só o true explícito liga; ausente, false, string ou lixo desligam", () => {
    expect(pagamentoNaConversaAtivoNaEmpresa(undefined)).toBe(false);
    expect(pagamentoNaConversaAtivoNaEmpresa({})).toBe(false);
    expect(pagamentoNaConversaAtivoNaEmpresa({ pagamento_na_conversa: { ativa: false } })).toBe(false);
    expect(pagamentoNaConversaAtivoNaEmpresa({ pagamento_na_conversa: { ativa: "true" } })).toBe(false);
    expect(pagamentoNaConversaAtivoNaEmpresa({ pagamento_na_conversa: "ligado" })).toBe(false);
    expect(pagamentoNaConversaAtivoNaEmpresa({ pagamento_na_conversa: { ativa: true } })).toBe(true);
  });
});

describe("o gate do módulo link_de_pagamento", () => {
  it("módulo não instalado desliga mesmo com a chave da empresa ligada", async () => {
    deps.moduloLigado.mockResolvedValue(false);
    const admin = bancoDaOrg({ settings: { pagamento_na_conversa: { ativa: true } }, status: "active" });

    await expect(pagamentoNaConversaLigado(admin, ORG)).resolves.toBe(false);
  });

  it("instalado mas sem a chave da empresa continua desligado (padrão de fábrica)", async () => {
    deps.moduloLigado.mockResolvedValue(true);
    const admin = bancoDaOrg({ settings: {}, status: "active" });

    await expect(pagamentoNaConversaLigado(admin, ORG)).resolves.toBe(false);
  });

  it("instalado + chave da empresa + org operante liga", async () => {
    deps.moduloLigado.mockResolvedValue(true);
    const admin = bancoDaOrg({
      settings: { pagamento_na_conversa: { ativa: true } },
      status: "active",
    });

    await expect(pagamentoNaConversaLigado(admin, ORG)).resolves.toBe(true);
  });

  it("org suspensa fica desligada mesmo com tudo ligado", async () => {
    deps.moduloLigado.mockResolvedValue(true);
    const admin = bancoDaOrg({
      settings: { pagamento_na_conversa: { ativa: true } },
      status: "suspended",
    });

    await expect(pagamentoNaConversaLigado(admin, ORG)).resolves.toBe(false);
  });

  it("erro de leitura do banco falha fechado", async () => {
    deps.moduloLigado.mockRejectedValue(new Error("banco fora"));
    const admin = bancoDaOrg(null);

    await expect(pagamentoNaConversaLigado(admin, ORG)).resolves.toBe(false);
    await expect(linkDePagamentoInstalado(admin)).resolves.toBe(false);
  });

  it("linkDePagamentoInstalado consulta o teto da instalação", async () => {
    deps.moduloLigado.mockResolvedValue(true);
    await expect(linkDePagamentoInstalado(bancoDaOrg(null))).resolves.toBe(true);
    expect(deps.moduloLigado).toHaveBeenCalledWith(expect.anything(), "link_de_pagamento");
  });
});
