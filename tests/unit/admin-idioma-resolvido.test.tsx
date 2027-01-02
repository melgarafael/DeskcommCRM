import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import tr from "@/lib/i18n/traducoes/tr.json";

const h = vi.hoisted(() => ({
  locale: null as string | null,
  guard: vi.fn(),
  trocarIdioma: vi.fn(async () => ({ ok: false })),
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: async () => {
    h.guard();
    return { user: { email: "admin@example.test", user_metadata: { locale: h.locale } } };
  },
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ is_platform_admin: true, locale: h.locale, idioma: "tr" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: async () => [] }));
vi.mock("@/lib/email/estado", () => ({ instalacaoSemSmtp: async () => false }));
vi.mock("@/lib/recursos-opcionais/catalogo", () => ({
  RECURSOS_OPCIONAIS: [],
  enderecoDoRecursoNoAdmin: vi.fn(),
}));
vi.mock("@/lib/instalacao/config", () => ({
  estadoParaTela: async () => ({ fonte: "ausente", configurado: false, valor: null }),
}));
vi.mock("@/app/actions/admin/salvarConfiguracaoDaInstalacao", () => ({
  salvarConfiguracaoDaInstalacao: vi.fn(),
  voltarConfiguracaoAoPadrao: vi.fn(),
}));
vi.mock("@/app/actions/settings/trocarIdioma", () => ({ trocarIdioma: h.trocarIdioma }));
vi.mock("@/components/admin/AdminSidebar", () => ({ AdminSidebar: () => null }));
vi.mock("@/components/admin/BuscaDoAdmin", () => ({ BuscaDoAdmin: () => null }));
vi.mock("@/components/admin/PlatformModeBanner", () => ({ PlatformModeBanner: () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/configuracao",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("not found");
  },
}));

afterEach(() => {
  cleanup();
  vi.doUnmock("#catalogos-embutidos");
  vi.resetModules();
  vi.clearAllMocks();
});

describe("admin usa o idioma resolvido também no navegador", () => {
  it.each([null, "tr"])("configuração e seletor em turco com locale pessoal %s", async (locale) => {
    h.locale = locale;
    vi.resetModules();
    const { default: Page } = await import("@/app/admin/(protected)/configuracao/page");
    const pagina = await Page();
    expect(pagina.props.children[0].props.titulo).toBe(tr["Configuração da instalação"]);
    const propsDoPainel = pagina.props.children[1].props;
    vi.resetModules();
    // A condição do bundle browser: nenhum catálogo já carregado no servidor.
    vi.doMock("#catalogos-embutidos", () => ({ CATALOGOS_EMBUTIDOS: {} }));
    const { default: Layout } = await import("@/app/admin/(protected)/layout");
    const { PainelDeConfiguracao } = await import("@/app/admin/(protected)/configuracao/_form");
    const { catalogoPronto, carregarCatalogo } = await import("@/lib/i18n/catalogos");
    const { useT, useIdioma } = await import("@/lib/i18n/IdiomaProvider");
    const vistos: string[] = [];
    function FilhoCliente() {
      const t = useT();
      const idioma = useIdioma();
      vistos.push(t("Privacidade"));
      return (
        <output data-testid="filho-cliente">
          {idioma}: {t("Privacidade")}
        </output>
      );
    }

    expect(catalogoPronto("tr")).toBe(false);
    const arvore = await Layout({
      children: (
        <>
          <PainelDeConfiguracao {...propsDoPainel} />
          <FilhoCliente />
        </>
      ),
    });
    await act(async () => {
      render(arvore);
      await carregarCatalogo("tr");
    });

    expect(h.guard).toHaveBeenCalledOnce();
    expect(catalogoPronto("tr")).toBe(true);
    expect(screen.getByRole("tab", { name: tr.Contatos })).toBeTruthy();
    expect(screen.getByText(tr.Privacidade, { selector: "label, span, h3, h2, div" })).toBeTruthy();
    expect(screen.getByTestId("filho-cliente").textContent).toBe(`tr: ${tr.Privacidade}`);
    expect(new Set(vistos)).toEqual(new Set([tr.Privacidade]));
    expect(document.documentElement.lang).toBe("tr");
    expect(screen.getByTestId("seletor-de-idioma").textContent).toBe("TR");

    const usuario = userEvent.setup();
    await usuario.click(screen.getByTestId("seletor-de-idioma"));
    expect(screen.getByTestId("idioma-tr").getAttribute("aria-current")).toBe("true");
    expect(screen.getByTestId("idioma-tr").textContent).toContain("Türkçe");
    await usuario.click(screen.getByTestId("idioma-es"));
    expect(h.trocarIdioma).toHaveBeenCalledWith("es");
    expect(screen.getByTestId("seletor-de-idioma").textContent).toBe("TR");
    expect(screen.getByTestId("filho-cliente").textContent).toBe(`tr: ${tr.Privacidade}`);
  });
});
