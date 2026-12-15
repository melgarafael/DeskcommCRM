import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { isPublicPath } from "@/lib/auth/public-paths";

import {
  caminhoDoPainelPublico,
  FORMATO_DA_CHAVE,
  gerarChaveDoLink,
  hashDaChave,
  linkPublicoDoSettings,
  novoLinkPublico,
} from "./link-publico";

describe("chave do link público do painel", () => {
  it("é pnl_ + 32 bytes em base64url, e cada uma é nova", () => {
    const chaves = new Set(Array.from({ length: 50 }, () => gerarChaveDoLink()));
    expect(chaves.size).toBe(50);
    for (const chave of chaves) {
      expect(chave).toMatch(FORMATO_DA_CHAVE);
      expect(Buffer.from(chave.slice(4), "base64url")).toHaveLength(32);
    }
  });

  it("o hash é o SHA-256 hex da chave inteira", () => {
    const chave = gerarChaveDoLink();
    expect(hashDaChave(chave)).toBe(createHash("sha256").update(chave).digest("hex"));
    expect(hashDaChave(chave)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("o que vai ao banco guarda só o hash, nunca a chave", () => {
    const agora = new Date("2026-12-15T12:00:00.000Z");
    const { chave, link } = novoLinkPublico("u-1", agora);
    expect(link).toEqual({ hash: hashDaChave(chave), criado_em: agora.toISOString(), criado_por: "u-1" });
    const gravado = JSON.stringify(link);
    expect(gravado).not.toContain(chave);
    expect(gravado).not.toContain(chave.slice(4));
  });

  it("o caminho público passa pelo proxy sem sessão, e só na forma exata", () => {
    const chave = gerarChaveDoLink();
    expect(isPublicPath(caminhoDoPainelPublico(chave))).toBe(true);
    expect(isPublicPath(`${caminhoDoPainelPublico(chave)}/x`)).toBe(false);
    expect(isPublicPath("/painel/")).toBe(false);
    expect(isPublicPath("/painel/qualquer")).toBe(false);
    expect(isPublicPath(`/painel/${chave.slice(4)}`)).toBe(false);
    expect(isPublicPath(`/painel/${chave}a`)).toBe(false);
  });
});

describe("linkPublicoDoSettings", () => {
  const link = { hash: "a".repeat(64), criado_em: "2026-12-15T12:00:00.000Z", criado_por: null };

  it("lê o link de settings.painel_comercial.link_publico", () => {
    expect(linkPublicoDoSettings({ painel_comercial: { enabled: true, link_publico: link } })).toEqual(link);
  });

  it("sem link, ou malformado, é null (falha fechada)", () => {
    expect(linkPublicoDoSettings(null)).toBeNull();
    expect(linkPublicoDoSettings({})).toBeNull();
    expect(linkPublicoDoSettings({ painel_comercial: { enabled: true } })).toBeNull();
    expect(linkPublicoDoSettings({ painel_comercial: { link_publico: { ...link, hash: "curto" } } })).toBeNull();
    expect(linkPublicoDoSettings({ painel_comercial: { link_publico: "texto" } })).toBeNull();
  });
});
