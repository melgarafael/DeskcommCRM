import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ idioma: "tr" as string | null }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => h.idioma ? { idioma: h.idioma } : null,
}));

import { metadataDoAdmin } from "@/app/admin/_metadata";
import tr from "@/lib/i18n/traducoes/tr.json";

describe("metadata do admin", () => {
  it("traduz o título pelo idioma resolvido e preserva os outros campos", async () => {
    h.idioma = "tr";
    const original = {
      title: "Configuração da instalação",
      description: "descrição existente",
      robots: { index: false },
    };
    expect(await metadataDoAdmin(original)()).toEqual({
      ...original,
      title: tr["Configuração da instalação"],
    });
    expect(original.title).toBe("Configuração da instalação");
  });

  it("sem usuário mantém o título no idioma padrão sem criar um guard", async () => {
    h.idioma = null;
    expect(await metadataDoAdmin({ title: "Configuração da instalação" })()).toEqual({
      title: "Configuração da instalação",
    });
  });
});
