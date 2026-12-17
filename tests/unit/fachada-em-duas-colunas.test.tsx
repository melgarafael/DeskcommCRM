// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";

/**
 * A FACHADA EM DUAS COLUNAS — contratos que a reorganização do layout não pode
 * quebrar: o contêiner do logo some quando não há logo, o título da página
 * continua sendo o único `<h1>` (o painel usa `<h2>`) e o painel não carrega
 * nome de marca em idioma nenhum.
 */

const mocks = vi.hoisted(() => ({
  marcaDaSaida: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: mocks.marcaDaSaida }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/components/auth/LoginForm", () => ({ LoginForm: () => null }));
vi.mock("@/components/auth/EntrarComGoogle", () => ({ EntrarComGoogle: () => null }));

const MARCA_PERSONALIZADA: MarcaDeSaida = {
  nome: "Vendas Turbo",
  logoUrl: null,
  accent: "#2f6f4e",
  accentFg: "#ffffff",
  origens: { nome: "banco", cor: "banco" },
};

async function fachada(marca: MarcaDeSaida, filho: React.ReactNode = <p>formulário</p>) {
  mocks.marcaDaSaida.mockResolvedValue(marca);
  const { default: PublicLayout } = await import("@/app/(public)/layout");
  return renderToStaticMarkup(await PublicLayout({ children: filho }));
}

/** O contêiner do logo é o único elemento com `empty:hidden` na casca. */
function conteinerDoLogo(html: string): string {
  const achado = html.match(/<div class="[^"]*\bempty:hidden\b[^"]*">([\s\S]*?)<\/div><p>/);
  expect(achado, "contêiner do logo (empty:hidden) não encontrado").not.toBeNull();
  return achado![1] ?? "";
}

describe("a casca em duas colunas", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.marcaDaSaida.mockReset();
    mocks.createClient.mockReset();
    mocks.createClient.mockResolvedValue({
      auth: { getUser: vi.fn(async () => ({ data: { user: null } })) },
    });
  });

  it("sem logo e com nome personalizado, o contêiner do logo fica realmente vazio", async () => {
    const html = await fachada(MARCA_PERSONALIZADA);

    // `empty:hidden` só esconde o que não tem NENHUM nó: um espaço ou um
    // `<div>` vazio dentro dele faria a margem inferior (`mb-10`) aparecer
    // como um buraco acima do formulário.
    expect(conteinerDoLogo(html)).toBe("");
    expect(html).not.toContain("<img");
  });

  it("sem logo e com o nome padrão do produto, o logotipo é inline (SVG), nunca <img>", async () => {
    const { DEFAULT_APP_NAME } = await import("@/lib/branding");
    const html = await fachada({ ...MARCA_PERSONALIZADA, nome: DEFAULT_APP_NAME });

    expect(html).not.toContain("<img");
    expect(conteinerDoLogo(html)).toContain("<svg");
  });

  it("com logo claro e escuro, os dois data-testid existem e o chip branco não é aplicado", async () => {
    const html = await fachada({
      ...MARCA_PERSONALIZADA,
      logoUrl: "https://cdn.exemplo.test/claro.png",
      logoDarkUrl: "https://cdn.exemplo.test/escuro.png",
    });

    expect(html).toContain('data-testid="logo-da-fachada"');
    expect(html).toContain('data-testid="logo-escuro-da-fachada"');
    expect(html).not.toContain("dark:bg-white");
  });

  it("com só o logo claro, o chip branco do tema escuro continua", async () => {
    const html = await fachada({
      ...MARCA_PERSONALIZADA,
      logoUrl: "https://cdn.exemplo.test/claro.png",
    });

    expect(html).toContain('data-testid="logo-da-fachada"');
    expect(html).not.toContain('data-testid="logo-escuro-da-fachada"');
    expect(html).toContain("dark:bg-white");
  });

  it("monta exatamente um painel, depois do formulário, e só um <h1> (o da página)", async () => {
    const html = await fachada(
      MARCA_PERSONALIZADA,
      <div>
        <h1>Entrar</h1>
      </div>,
    );

    expect(html.match(/<aside\b/g)).toHaveLength(1);
    expect(html).toMatch(/<aside\b[^>]*aria-labelledby="/);
    expect(html.indexOf("<h1>Entrar</h1>")).toBeGreaterThan(-1);
    expect(html.indexOf("<h1>Entrar</h1>")).toBeLessThan(html.indexOf("painel-da-fachada"));
    // O título do painel é <h2> (nome da região), para a página ter um só <h1>.
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html.match(/<h2\b/g)).toHaveLength(1);
  });

  it("a tela de login inteira (casca + página) tem um único <h1>", async () => {
    mocks.marcaDaSaida.mockResolvedValue(MARCA_PERSONALIZADA);
    const { default: PublicLayout } = await import("@/app/(public)/layout");
    const { default: LoginPage } = await import("@/app/(public)/login/page");
    const pagina = await LoginPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(await PublicLayout({ children: pagina }));

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(">Entrar</h1>");
    // O link de recuperação mora na página, depois do formulário (a ordem de Tab
    // do e2e é Email → Senha → Mostrar senha → Entrar), e é um só.
    expect(html.match(/href="\/login\/forgot"/g)).toHaveLength(1);
    expect(html.match(/>Esqueci minha senha</g)).toHaveLength(1);
    expect(html.indexOf("/login/forgot")).toBeGreaterThan(html.indexOf("</form>"));
    expect(html).toContain('href="/signup"');
  });

  it("o painel, em nenhum idioma, escreve o nome de uma marca", async () => {
    const { IDIOMAS: idiomas } = await import("@/lib/i18n/idiomas");
    const { PainelDeApresentacao } = await import("@/components/auth/PainelDeApresentacao");

    for (const idioma of idiomas) {
      const html = renderToStaticMarkup(<PainelDeApresentacao idioma={idioma} />);
      expect(html, idioma).not.toMatch(/deskcomm|whitelabel|vendas turbo/i);
      expect(html, idioma).toContain("<h2");
      expect(html, idioma).not.toContain("<h1");
    }
  });
});

describe("as páginas públicas mantêm um título (h1) próprio e não importam o painel", () => {
  const PAGINAS = [
    "login/page.tsx",
    "login/forgot/page.tsx",
    "login/mfa/page.tsx",
    "login/recovery/page.tsx",
    "login/reset/page.tsx",
    "login/continuar/page.tsx",
    "signup/page.tsx",
    "trocar-senha/page.tsx",
  ];

  for (const arquivo of PAGINAS) {
    it(`${arquivo}: tem <h1> e não monta o painel nem um <aside> próprio`, () => {
      const fonte = readFileSync(join(process.cwd(), "app/(public)", arquivo), "utf8");

      expect(fonte).toMatch(/<h1\b/);
      expect(fonte).not.toMatch(/PainelDeApresentacao|<aside\b/);
    });
  }
});
