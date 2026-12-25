import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { AuthProvider } from "@/hooks/auth/AuthProvider";
import type { AuthUser, Role } from "@/lib/auth/types";

import { LinkPorPapel } from "./LinkPorPapel";

vi.mock("@/lib/supabase/browser", () => ({
  resetRealtimeAuthentication: vi.fn(),
  createClient: () => ({ auth: { refreshSession: vi.fn() } }),
}));

const pessoa: AuthUser = {
  id: "actor",
  email: "actor@example.test",
  full_name: null,
  avatar_url: null,
  organizations: [],
  idioma: "pt-BR",
  is_platform_admin: false,
};
const plataforma: AuthUser = { ...pessoa, is_platform_admin: true, platform_admin_scope: "full" };
const emSuporte: AuthUser = {
  ...plataforma,
  support: {
    id: "support",
    organization_id: "org",
    actor_user_id: "actor",
    auth_session_id: "session",
    previous_organization_id: null,
    expires_at: "2030-01-01T00:00:00Z",
    name: "Organização",
    locale: "pt-BR",
    access_mode: "support_readonly",
    status: "active",
  },
};

const ROTULO = "Abrir a página";
const AVISO = "Peça a quem administra";
const PAPEIS = ["viewer", "agent", "manager", "admin"] as const;

const PAGINAS: { href: string; entram: readonly Role[] }[] = [
  { href: "/app/integrations/amigo", entram: ["agent", "manager", "admin"] },
  { href: "/app/ai/providers", entram: ["manager", "admin"] },
  { href: "/app/audit", entram: ["manager", "admin"] },
  { href: "/app/connections", entram: ["admin"] },
  { href: "/app/lgpd/requests", entram: ["admin"] },
];
const CASOS = PAGINAS.flatMap(({ href, entram }) =>
  PAPEIS.map((papel) => ({ href, papel, entra: entram.includes(papel) })),
);
const BARRADOS = CASOS.filter((caso) => !caso.entra);

function montar(
  user: AuthUser,
  papel: Role | null,
  props: Omit<ComponentProps<typeof LinkPorPapel>, "children">,
) {
  return render(
    <AuthProvider
      user={user}
      activeOrg={papel ? { orgId: "org", name: "Organização", role: papel } : null}
    >
      <LinkPorPapel semAcesso={<span>{AVISO}</span>} {...props}>
        {ROTULO}
      </LinkPorPapel>
    </AuthProvider>,
  );
}

function esperaLink(container: HTMLElement, href: string) {
  expect(screen.getByRole("link", { name: ROTULO })).toHaveAttribute("href", href);
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(screen.queryByText(AVISO)).toBeNull();
}

function esperaSoOTexto(container: HTMLElement, href: string) {
  expect(container.querySelector("a")).toBeNull();
  expect(container.innerHTML).not.toContain(href);
  expect(screen.queryByText(ROTULO)).toBeNull();
  expect(screen.getByText(AVISO)).toBeInTheDocument();
}

describe("LinkPorPapel: o papel na organização", () => {
  describe.each([
    ["modo padrão", false],
    ["modo soPeloPapel", true],
  ])("%s", (_modo, soPeloPapel) => {
    it.each(CASOS)("$papel em $href: recebe o link = $entra", ({ href, papel, entra }) => {
      const { container } = montar(pessoa, papel, { href, soPeloPapel });
      if (entra) esperaLink(container, href);
      else esperaSoOTexto(container, href);
    });
  });

  it.each(PAPEIS)("%s recebe o link da página aberta a todos os papéis", (papel) => {
    const { container } = montar(pessoa, papel, { href: "/app/inbox" });
    esperaLink(container, "/app/inbox");
  });
});

describe("LinkPorPapel: administrador da plataforma com papel baixo", () => {
  it.each(["/app/connections", "/app/audit", "/app/lgpd/requests"])(
    "recebe o link de %s, que aceita a plataforma",
    (href) => {
      const { container } = montar(plataforma, "viewer", { href });
      esperaLink(container, href);
    },
  );

  it.each(BARRADOS)("soPeloPapel: $papel em $href recebe só o texto", ({ href, papel }) => {
    const { container } = montar(plataforma, papel, { href, soPeloPapel: true });
    esperaSoOTexto(container, href);
  });

  it.each(BARRADOS)("em acompanhamento: $papel em $href recebe só o texto", ({ href, papel }) => {
    const { container } = montar(emSuporte, papel, { href });
    esperaSoOTexto(container, href);
  });
});

describe("LinkPorPapel: semAcesso", () => {
  it("sem o texto informado, quem não pode não recebe nada", () => {
    montar(pessoa, "manager", { href: "/app/connections", semAcesso: undefined });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(ROTULO)).toBeNull();
    expect(screen.queryByText(AVISO)).toBeNull();
  });
});

describe("LinkPorPapel: destino com query string", () => {
  const href = "/app/connections?aba=graph&sub=templates";

  it("quem a página deixa entrar recebe o link com a query inteira", () => {
    const { container } = montar(pessoa, "admin", { href });
    esperaLink(container, href);
  });

  it.each(["viewer", "agent", "manager"] as const)("%s recebe só o texto", (papel) => {
    const { container } = montar(pessoa, papel, { href });
    esperaSoOTexto(container, "/app/connections");
  });

  it("a query não empresta o acesso de outra página", () => {
    const { container } = montar(pessoa, "viewer", { href: "/app/connections?volta=/app/inbox" });
    esperaSoOTexto(container, "/app/connections");
  });
});

describe("LinkPorPapel: destino fora do catálogo", () => {
  const FORA = [
    "/app/pagina-que-nao-existe",
    "/app/connections/detalhe",
    "/app/connections#numeros",
    "https://example.test/app/connections",
  ];

  it.each(FORA)("%s fica fechado para o admin e para a plataforma", (href) => {
    const admin = montar(pessoa, "admin", { href });
    esperaSoOTexto(admin.container, href);
    admin.unmount();
    const daPlataforma = montar(plataforma, "admin", { href });
    esperaSoOTexto(daPlataforma.container, href);
  });
});

describe("LinkPorPapel: sem organização ativa ou sem sessão", () => {
  it.each(["/app/inbox", "/app/connections"])("sem organização, %s vira texto", (href) => {
    const { container } = montar(pessoa, null, { href });
    esperaSoOTexto(container, href);
  });

  it("sem organização, a plataforma recebe o link no modo padrão e o texto no soPeloPapel", () => {
    const href = "/app/connections";
    const padrao = montar(plataforma, null, { href });
    esperaLink(padrao.container, href);
    padrao.unmount();
    const peloPapel = montar(plataforma, null, { href, soPeloPapel: true });
    esperaSoOTexto(peloPapel.container, href);
  });

  it("sem sessão, lança em vez de mostrar o link", () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => render(<LinkPorPapel href="/app/inbox">{ROTULO}</LinkPorPapel>)).toThrow(
        "useAuth must be used inside <AuthProvider>",
      );
      expect(screen.queryByRole("link")).toBeNull();
    } finally {
      erro.mockRestore();
    }
  });
});
