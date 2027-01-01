// @vitest-environment jsdom
/**
 * /app/settings/recados no servidor (desenho: C8): quem não passa em
 * `podeVerRecados` recebe 404 — a tela não confirma nem que existe —, antes de
 * qualquer leitura do canal. `podeVerRecados` é a real; o que varia é a pessoa
 * e se o canal está ativo.
 */
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ativo: true,
  usuario: null as unknown,
  noCabecalho: vi.fn(async () => true),
  provaDeMfa: vi.fn(async (_regua: unknown) => {}),
  reguaEstrita: vi.fn(async () => false),
  cliente: vi.fn((_props: { origem: string; gavetaPropria: boolean }) => null),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => h.usuario,
  exigirProvaDeMfa: h.provaDeMfa,
  mfaEmDividaEstrita: h.reguaEstrita,
}));
vi.mock("@/lib/recados/chaves", () => ({ canalAtivo: () => h.ativo }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacaoOuErro: async () => null }));
vi.mock("@/lib/recados/painel", () => ({ recadosNoCabecalho: h.noCabecalho }));
vi.mock("@/lib/recados/busca", () => ({ pedidoDosRecados: () => ({ url: "https://arquivos.exemplo/publicado.json" }) }));
vi.mock("@/components/settings/CabecalhoDaSubTela", () => ({
  CabecalhoDaSubTela: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./_client", () => ({ BotaoAbrirRecados: () => null, RecadosClient: h.cliente }));

import Page from "./page";

const DONO = { id: "dono", idioma: "pt-BR", is_platform_admin: true, platform_admin_scope: "full", support: null };

beforeEach(() => {
  vi.clearAllMocks();
  h.ativo = true;
  h.usuario = DONO;
  h.noCabecalho.mockResolvedValue(true);
});

afterEach(cleanup);

describe("/app/settings/recados", () => {
  it.each([
    ["sem sessão", null],
    ["quem atende", { ...DONO, is_platform_admin: false, platform_admin_scope: null }],
    ["administrador de uma organização", { ...DONO, is_platform_admin: false, platform_admin_scope: null, role: "admin" }],
    ["platform admin só de suporte", { ...DONO, platform_admin_scope: "support_readonly" }],
    ["o dono dentro de uma sessão de suporte", { ...DONO, support: { id: "s", access_mode: "full", status: "active" } }],
  ])("%s → 404, sem cobrar MFA nem ler nada do canal", async (_quem, usuario) => {
    h.usuario = usuario;
    await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.provaDeMfa).not.toHaveBeenCalled();
    expect(h.noCabecalho).not.toHaveBeenCalled();
  });

  it("canal dormente (sem chave pública) → 404 até para o dono", async () => {
    h.ativo = false;
    await expect(Page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.noCabecalho).not.toHaveBeenCalled();
  });

  it("controle: o dono abre a tela, pela régua estrita de MFA, com a origem lida no servidor", async () => {
    render(await Page());
    expect(h.provaDeMfa).toHaveBeenCalledWith(h.reguaEstrita);
    expect(h.cliente.mock.calls[0]?.[0]).toEqual({
      origem: "https://arquivos.exemplo/publicado.json",
      gavetaPropria: false,
    });
  });

  it("com tudo desligado o cabeçalho não tem a gaveta: a página monta a sua", async () => {
    h.noCabecalho.mockResolvedValue(false);
    render(await Page());
    expect(h.cliente.mock.calls[0]?.[0]).toMatchObject({ gavetaPropria: true });
  });
});
