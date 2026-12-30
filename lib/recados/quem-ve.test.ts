// @vitest-environment node
/**
 * Quem vê os recados (desenho: C8), e a marca própria em falha fechada.
 */
import { createHash, createPublicKey } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: { RECADOS_CHAVE_PUBLICA: "", APP_NAME: "", APP_LOGO_URL: "", APP_ACCENT_HEX: "" },
  marca: null as unknown,
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacaoOuErro: async () => h.marca }));

import type { SupportContext } from "@/lib/impersonate/support";

import { CHAVES_EMBUTIDAS } from "./chaves";
import { podeVerRecados, temMarcaPropria } from "./quem-ve";

const suporte: SupportContext = {
  id: "11111111-1111-4111-8111-111111111111",
  organization_id: "22222222-2222-4222-8222-222222222222",
  actor_user_id: "33333333-3333-4333-8333-333333333333",
  auth_session_id: "44444444-4444-4444-8444-444444444444",
  previous_organization_id: null,
  expires_at: "2099-01-01T00:00:00Z",
  name: "Suporte",
  locale: null,
  access_mode: "full",
  status: "active",
};

beforeEach(() => {
  h.env.RECADOS_CHAVE_PUBLICA = "uma-chave-de-teste";
  h.env.APP_NAME = "";
  h.env.APP_LOGO_URL = "";
  h.marca = null;
});

describe("podeVerRecados", () => {
  it("só o dono da instalação (escopo full), fora de sessão de suporte", () => {
    expect(podeVerRecados({ is_platform_admin: true, platform_admin_scope: "full", support: null })).toBe(true);
    expect(podeVerRecados({ is_platform_admin: false, platform_admin_scope: null, support: null })).toBe(false);
    expect(podeVerRecados({ is_platform_admin: true, platform_admin_scope: "support_readonly", support: null })).toBe(
      false,
    );
    expect(podeVerRecados({ is_platform_admin: true, platform_admin_scope: "full", support: suporte })).toBe(false);
  });

  it("as chaves embutidas são as do mantenedor: uma de uso e uma de reserva, com a impressão digital da cerimônia", () => {
    // Trocar uma chave é trocar quem fala com toda instalação. Este caso obriga a
    // troca a aparecer em dois arquivos, com a impressão digital à vista de quem revisa.
    const impressao = (spki: string) =>
      createHash("sha256").update(Buffer.from(spki, "base64")).digest("hex").slice(0, 16).toUpperCase().match(/.{4}/g)!.join("-");
    expect(CHAVES_EMBUTIDAS.map((c) => [c.id, c.papel, impressao(c.spki)])).toEqual([
      ["R1", "uso", "A008-E2E0-4D4E-7FB5"],
      ["R0", "reserva", "E3AA-8B4F-E3CC-433E"],
    ]);
    // Cada uma é uma chave Ed25519 de verdade, não um texto qualquer em base64.
    for (const c of CHAVES_EMBUTIDAS) {
      expect(createPublicKey({ key: Buffer.from(c.spki, "base64"), format: "der", type: "spki" }).asymmetricKeyType).toBe("ed25519");
    }
  });

  it("sem chave no `.env`, valem as embutidas: o dono vê", () => {
    h.env.RECADOS_CHAVE_PUBLICA = "";
    expect(podeVerRecados({ is_platform_admin: true, platform_admin_scope: "full", support: null })).toBe(true);
  });
});

describe("temMarcaPropria", () => {
  it("marca do produto → não; nome ou logo próprios → sim", async () => {
    expect(await temMarcaPropria()).toBe(false);
    h.env.APP_NAME = "Acme CRM";
    expect(await temMarcaPropria()).toBe(true);
    h.env.APP_NAME = "";
    h.marca = { logo_url: "https://cdn.exemplo.test/logo.png" };
    expect(await temMarcaPropria()).toBe(true);
  });

  it("marca que não pôde ser lida conta como própria (falha fechada)", async () => {
    h.marca = "erro";
    expect(await temMarcaPropria()).toBe(true);
  });
});
