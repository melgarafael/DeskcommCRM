import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ linha: null as unknown, erro: null as unknown, caminho: null as string | null, documento: false, mfaEmDivida: false }));
const adminClient = {
  from: () => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: estado.linha, error: estado.erro }) }) }),
  }),
};
vi.mock("@/lib/channels/health", () => ({ listarConexoesCaidas: async () => [] }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminClient }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: "user-1", idioma: "pt-BR", is_platform_admin: false, support: null, organizations: [] }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "admin", interface_settings: null }),
  isMfaEnrolled: async () => true,
  // Dublê com estado, não no-op: com a guarda muda, o redirect de `/app` pode
  // subir para antes dela sem nenhum teste reprovar.
  exigirProvaDeMfa: async () => {
    if (estado.mfaEmDivida) throw new Error(`redirect:/login/mfa?next=${encodeURIComponent(estado.caminho ?? "/app")}`);
  },
  requiresMfa: async () => false,
}));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`redirect:${destino}`);
  },
}));
// `getAll` não é enfeite: o cliente da sessão (`lib/supabase/server`) lê os
// cookies por ele. Um dublê só com `get` derruba a casca — e o teste passaria
// com o erro registrado como unhandled, que é ainda pior (#3088).
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers([
      ...(estado.caminho ? [["x-pathname", estado.caminho] as [string, string]] : []),
      ...(estado.documento ? [["sec-fetch-dest", "document"] as [string, string]] : []),
    ]),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacao: async () => ({}) }));
vi.mock("@/lib/branding/organizacao", () => ({
  resolverMarcaDaOrganizacao: () => ({
    name: "Deskcomm", logoUrl: null, cor: "#000000",
    origens: { nome: "instalacao", logoUrl: "instalacao", cor: "instalacao" },
  }),
}));

beforeEach(() => {
  estado.linha = { onboarded_at: "2026-01-01", status: "active", settings: null };
  estado.erro = null;
  estado.caminho = null;
  estado.documento = false;
  estado.mfaEmDivida = false;
});

describe("layout de /app × org parada", () => {
  it("org suspensa que nunca terminou o onboarding vai para /account-suspended, não /onboarding", async () => {
    estado.linha = { onboarded_at: null, status: "suspended", settings: null };
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).rejects.toThrow("redirect:/account-suspended");
  });

  it("leitura de organizations que falha LANÇA em vez de renderizar a casca", async () => {
    estado.linha = null;
    estado.erro = { message: "connection reset" };
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).rejects.toThrow(/organizacao_ilegivel/);
  });

  it("CONTROLE: org ativa e onboardada renderiza", async () => {
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).resolves.toBeTruthy();
  });
});

// A entrada `/app` redireciona no LAYOUT, fora do Suspense de `loading.tsx`:
// só ali o `redirect()` ainda vira 307. Dentro de `page.tsx` ele sai depois de
// o Next responder 200, e o navegador carrega dois documentos.
describe("layout de /app × a entrada /app", () => {
  it("em /app, redireciona para a tela inicial antes de desenhar a casca", async () => {
    estado.caminho = "/app";
    estado.documento = true;
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).rejects.toThrow("redirect:/app/inbox");
  });

  it("em /app, as guardas vêm antes: org suspensa vai para /account-suspended", async () => {
    estado.caminho = "/app";
    estado.documento = true;
    estado.linha = { onboarded_at: "2026-01-01", status: "suspended", settings: null };
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).rejects.toThrow("redirect:/account-suspended");
  });

  it("em /app, a prova de MFA vem antes: quem deve a prova vai para /login/mfa, não para /app/inbox", async () => {
    estado.caminho = "/app";
    estado.documento = true;
    estado.mfaEmDivida = true;
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).rejects.toThrow("redirect:/login/mfa?next=%2Fapp");
  });

  it("em /app fora da carga de documento (RSC, Server Action), NÃO redireciona: entrava em laço", async () => {
    estado.caminho = "/app";
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).resolves.toBeTruthy();
  });

  it("CONTROLE: em /app/inbox, renderiza a casca", async () => {
    estado.caminho = "/app/inbox";
    estado.documento = true;
    const { default: AppLayout } = await import("@/app/app/layout");
    await expect(AppLayout({ children: null })).resolves.toBeTruthy();
  });
});
