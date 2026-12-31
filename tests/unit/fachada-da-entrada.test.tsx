// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarcaDeSaida } from "@/lib/branding/saida";

/**
 * A FACHADA DAS TELAS DE ACESSO — contratos que o reajuste do layout não pode
 * quebrar: o contêiner do logo some quando não há logo, o logo do revendedor
 * continua centrado e com teto de 80 px, o título da página continua sendo o
 * único `<h1>`, e a casca não acrescenta texto próprio ao lado do formulário
 * (doc 549, letra B: a primeira tela de toda instalação mostra só a marca dela).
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

describe("a casca das telas de acesso", () => {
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

  it("a casca não escreve texto próprio: logo centrado, teto de 80 px, e só o <h1> da página", async () => {
    const html = await fachada(
      { ...MARCA_PERSONALIZADA, logoUrl: "https://cdn.exemplo.test/claro.png" },
      <div>
        <h1>Entrar</h1>
      </div>,
    );

    // Tirando as tags, o único texto visível é o da página: nenhuma frase fixa ao
    // lado do formulário (o `alt` do logo é atributo, não texto).
    expect(html.replace(/<[^>]+>/g, "")).toBe("Entrar");
    expect(html).not.toMatch(/<aside\b|<h2\b/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    // O teto do logo do revendedor é o que `tests/e2e/marca-logo.spec.ts` mede (80 px).
    expect(html).toMatch(/data-testid="logo-da-fachada"[^>]*class="[^"]*\bmax-h-20\b/);
    expect(html).not.toMatch(/max-h-14|lg:absolute/);
    expect(html).toMatch(/\bempty:hidden"><div class="flex justify-center">/);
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
});

describe("as páginas públicas mantêm um título (h1) próprio", () => {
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
    it(`${arquivo}: tem <h1> e não monta um <aside> próprio`, () => {
      const fonte = readFileSync(join(process.cwd(), "app/(public)", arquivo), "utf8");

      expect(fonte).toMatch(/<h1\b/);
      expect(fonte).not.toMatch(/<aside\b/);
    });
  }
});
