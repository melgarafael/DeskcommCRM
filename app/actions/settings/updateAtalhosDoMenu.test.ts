import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A AÇÃO dos ATALHOS EXTERNOS NO MENU (`/admin/marca`).
 *
 * O portão roda DE VERDADE (`escritaDeAdminOuRecusa` → `requirePlatformAdmin`):
 * só o cliente do Supabase e o `redirect` do Next são simulados. É assim que o
 * teste prova as quatro recusas como elas acontecem em produção — quem não é
 * platform admin é REDIRECIONADO para `/admin/forbidden`; platform admin
 * somente leitura, com MFA devido ou em acompanhamento administrativo recebe
 * `{ ok: false, erro }` — e que, em nenhuma delas, nada é gravado.
 */
const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  headers: vi.fn(),
  loadAuthUser: vi.fn(),
  mfaEmDividaEstrita: vi.fn(),
  gravarPelaTela: vi.fn(),
  valorDaInstalacao: vi.fn(),
  getUser: vi.fn(),
  linhaDoPlatformAdmin: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT:${destino}`), { digest: `NEXT_REDIRECT;${destino}` });
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.loadAuthUser,
  mfaEmDividaEstrita: mocks.mfaEmDividaEstrita,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: mocks.getUser,
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2" } }) },
    },
    from: () => {
      const cadeia = {
        select: () => cadeia,
        eq: () => cadeia,
        is: () => cadeia,
        maybeSingle: async () => ({ data: mocks.linhaDoPlatformAdmin(), error: null }),
      };
      return cadeia;
    },
  }),
}));
vi.mock("@/lib/instalacao/config", () => ({
  gravarPelaTela: mocks.gravarPelaTela,
  valorDaInstalacao: mocks.valorDaInstalacao,
}));

import { invalidarAtalhosDoMenu } from "@/lib/branding/atalhos-do-menu-leitura";

import { updateAtalhosDoMenu } from "./updateAtalhosDoMenu";

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", factors: [] };
const VALIDO = { nome: "Central de ajuda", url: "https://ajuda.exemplo.test" };

function semGravacao() {
  expect(mocks.gravarPelaTela).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
}

describe("updateAtalhosDoMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidarAtalhosDoMenu();
    mocks.headers.mockResolvedValue(new Headers({ "x-request-id": "req-teste", "user-agent": "teste" }));
    mocks.getUser.mockResolvedValue({ data: { user: ADMIN } });
    mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "full", mfa_required: false, revoked_at: null });
    mocks.mfaEmDividaEstrita.mockResolvedValue(false);
    mocks.loadAuthUser.mockResolvedValue({ support: null });
    // A releitura depois da escrita devolve o que foi gravado.
    mocks.gravarPelaTela.mockImplementation(async (_chave: string, valor: string) => {
      mocks.valorDaInstalacao.mockResolvedValue({ valor, fonte: "banco" });
      return { ok: true };
    });
  });

  describe("C4: o portão vem antes da entrada, e nada é gravado", () => {
    it("quem não é platform admin (admin de organização) é redirecionado para /admin/forbidden", async () => {
      mocks.linhaDoPlatformAdmin.mockReturnValue(null);
      await expect(updateAtalhosDoMenu({ atalhos: [VALIDO] })).rejects.toThrow("NEXT_REDIRECT:/admin/forbidden");
      semGravacao();
    });

    it("platform admin somente leitura recebe { ok: false, erro }", async () => {
      mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "support_readonly", mfa_required: false, revoked_at: null });
      expect(await updateAtalhosDoMenu({ atalhos: [VALIDO] })).toEqual({
        ok: false,
        erro: "Esta ação exige acesso completo à instalação.",
      });
      semGravacao();
    });

    it("platform admin com MFA devido recebe { ok: false, erro }", async () => {
      mocks.mfaEmDividaEstrita.mockResolvedValue(true);
      expect(await updateAtalhosDoMenu({ atalhos: [VALIDO] })).toEqual({
        ok: false,
        erro: "Confirme a verificação em duas etapas.",
      });
      semGravacao();
    });

    it("sessão de suporte (acompanhamento administrativo) recebe { ok: false, erro }", async () => {
      mocks.loadAuthUser.mockResolvedValue({ support: { status: "active" } });
      const r = await updateAtalhosDoMenu({ atalhos: [VALIDO] });
      expect(r).toEqual({ ok: false, erro: "Saia do acompanhamento administrativo antes de mudar a marca." });
      semGravacao();
    });
  });

  describe("C3: cada recusa na chave do campo, e nada é gravado", () => {
    const url = (u: string) => ({ atalhos: [{ nome: "Central de ajuda", url: u }] });
    const nome = (n: string) => ({ atalhos: [{ nome: n, url: "https://ajuda.exemplo.test" }] });
    const casos: [string, unknown, string][] = [
      ["http://", url("http://ajuda.exemplo.test"), "atalhos.0.url"],
      ["javascript:", url("javascript:alert(1)"), "atalhos.0.url"],
      ["data:", url("data:text/html,oi"), "atalhos.0.url"],
      ["usuário e senha", url("HTTPS://user:senha@ajuda.exemplo.test"), "atalhos.0.url"],
      ["espaço antes do esquema", url(" https://ajuda.exemplo.test"), "atalhos.0.url"],
      ["tab no meio", url("https://ajuda.exem\tplo.test"), "atalhos.0.url"],
      ["#fragmento", url("https://ajuda.exemplo.test/#frag"), "atalhos.0.url"],
      ["2049 caracteres", url(`https://ajuda.exemplo.test/${"a".repeat(2049 - 27)}`), "atalhos.0.url"],
      ["nome vazio", nome("   "), "atalhos.0.nome"],
      ["nome com 25 caracteres", nome("a".repeat(25)), "atalhos.0.nome"],
      ["nome com U+202E", nome("Ajuda‮etset"), "atalhos.0.nome"],
      ["nome com U+200B", nome("Aju​da"), "atalhos.0.nome"],
      ["nome repetido", { atalhos: [VALIDO, { nome: "central de ajuda", url: "https://faturas.exemplo.test" }] }, "atalhos"],
      ["4º item", { atalhos: [1, 2, 3, 4].map((i) => ({ nome: `Item ${i}`, url: `https://i${i}.exemplo.test` })) }, "atalhos"],
    ];
    it.each(casos)("%s → { ok: false, erros } em %s", async (_caso, entrada, chave) => {
      const r = await updateAtalhosDoMenu(entrada);
      expect(r.ok).toBe(false);
      expect("erros" in r && Object.keys(r.erros)).toEqual([chave]);
      semGravacao();
    });

    it("o caso dos 2049 caracteres tem mesmo 2049 (e 2048 passa)", async () => {
      const base = "https://ajuda.exemplo.test/";
      expect(`${base}${"a".repeat(2049 - base.length)}`.length).toBe(2049);
      const r = await updateAtalhosDoMenu(url(`${base}${"a".repeat(2048 - base.length)}`));
      expect(r.ok).toBe(true);
    });

    it("o erro do item certo aponta o índice certo", async () => {
      const r = await updateAtalhosDoMenu({ atalhos: [VALIDO, { nome: "Faturas", url: "http://faturas.exemplo.test" }] });
      expect(r).toEqual({ ok: false, erros: { "atalhos.1.url": "O endereço precisa começar com https://" } });
    });

    it("um endereço válido com maiúsculas é gravado normalizado (e o nome aparado)", async () => {
      const r = await updateAtalhosDoMenu({
        atalhos: [{ nome: "  Central de ajuda ", url: "HTTPS://Ajuda.Exemplo.TEST/Duvidas?lingua=pt" }],
      });
      const gravado = [{ nome: "Central de ajuda", url: "https://ajuda.exemplo.test/Duvidas?lingua=pt" }];
      expect(mocks.gravarPelaTela).toHaveBeenCalledWith("APP_ATALHOS_DO_MENU", JSON.stringify(gravado), {
        ehSegredo: false,
        ator: ADMIN.id,
      });
      expect(r).toEqual({ ok: true, atalhos: gravado });
    });

    it("remover o último atalho grava []", async () => {
      const r = await updateAtalhosDoMenu({ atalhos: [] });
      expect(mocks.gravarPelaTela).toHaveBeenCalledWith("APP_ATALHOS_DO_MENU", "[]", expect.anything());
      expect(r).toEqual({ ok: true, atalhos: [] });
    });
  });

  it("C5: uma gravação = 1 linha platform_branding.updated, com nomes e hosts e sem a query", async () => {
    await updateAtalhosDoMenu({
      atalhos: [VALIDO, { nome: "Faturas", url: "https://faturas.exemplo.test/portal?conta=12345" }],
    });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const linha = mocks.audit.mock.calls[0]![0];
    expect(linha).toMatchObject({
      action: "platform_branding.updated",
      actorUserId: ADMIN.id,
      resourceType: "platform_branding",
      actingAsPlatformAdmin: true,
      metadata: {
        fields_changed: ["menu_shortcuts"],
        menu_shortcuts: [
          { nome: "Central de ajuda", host: "ajuda.exemplo.test" },
          { nome: "Faturas", host: "faturas.exemplo.test" },
        ],
      },
    });
    expect(JSON.stringify(linha)).not.toContain("conta=12345");
    expect(JSON.stringify(linha)).not.toContain("/portal");
  });
});
