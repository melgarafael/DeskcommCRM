/**
 * #6513 — O ADMINISTRADOR DA INSTALAÇÃO NÃO É MANDADO PARA `/get-started`.
 *
 * O estado é o da instalação vazia: uma organização, um usuário,
 * `is_platform_admin = true`, `role = null` (nenhuma `organizations` selecionada).
 * A frase antiga dizia "Configure sua organização ou aceite um convite" e o link
 * "Configurar minha organização" abria `/get-started` — que CRIA outra
 * organização em vez de escolher a que já existe. Para ele a porta certa é o
 * seletor "Selecionar org" do topo (`TenantSwitcher`), que o `Sidebar` e o
 * próprio seletor já mostram para `is_platform_admin`.
 *
 * Duas metades, e a segunda pesa igual: com o sinal (`podeEscolherOrg`), a frase
 * aponta o seletor e NÃO oferece `/get-started`; sem ele — o usuário comum que
 * realmente precisa da recuperação do primeiro acesso — a frase e o link antigos
 * continuam byte a byte. E os DOIS chamadores de servidor (a Caixa de entrada e
 * o `NavHub` dos hubs) entregam o sinal derivado de `user.is_platform_admin`:
 * um `true` fixo derrubaria o controle, e um sinal ausente derrubaria o caso do
 * administrador.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: {
    id: "user-1",
    idioma: "pt-BR",
    is_platform_admin: false,
    support: null as unknown,
  },
  org: null as null | { orgId: string; role: string },
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => h.user,
  requireAuth: async () => h.user,
  resolveActiveOrg: async () => h.org,
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/components/inbox/InboxLayout", () => ({ InboxLayout: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/inbox/rascunho-sugerido", () => ({ lerRascunho: async () => null }));
vi.mock("@/app/actions/inbox/modulosDaLateral", () => ({
  carregarModulosDaLateral: async () => ({ modulos: [] }),
}));
vi.mock("@/app/actions/inbox/abasDaInbox", () => ({
  carregarAbasDaInbox: async () => ({ abas: [] }),
}));
vi.mock("@/lib/extensions/layout-da-organizacao", () => ({
  lerLayoutDaExtensaoDaOrganizacao: async () => null,
}));

import { AvisoSemOrganizacao } from "./AvisoSemOrganizacao";
import { NavHub } from "./NavHub";
import InboxPage from "@/app/app/inbox/page";

afterEach(cleanup);

beforeEach(() => {
  h.user = { id: "user-1", idioma: "pt-BR", is_platform_admin: false, support: null };
  h.org = null;
});

const seletorMencionado = () => screen.getByText(/Escolha a organização no seletor do topo/);
const linkParaGetStarted = () => document.querySelector('a[href="/get-started"]');

describe("AvisoSemOrganizacao — o caminho do platform admin sem organização", () => {
  it("com podeEscolherOrg, a frase menciona o seletor e NÃO tem link para /get-started", () => {
    render(<AvisoSemOrganizacao idioma="pt-BR" className="x" podeEscolherOrg />);
    expect(seletorMencionado()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
    // Nem sob a forma de link nem de texto: a alternativa antiga não sobra.
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Configure sua organização ou aceite um convite/)).toBeNull();
  });

  it("CONTROLE — sem o sinal, a frase e o link antigos continuam", () => {
    render(<AvisoSemOrganizacao idioma="pt-BR" className="x" />);
    expect(
      screen.getByText(/Você não tem nenhuma organização ativa\. Configure sua organização ou aceite um convite\./),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Configurar minha organização" }).getAttribute("href")).toBe(
      "/get-started",
    );
    expect(screen.queryByText(/seletor do topo/)).toBeNull();
  });

  it("traduz a frase nova quando o idioma é espanhol", () => {
    render(<AvisoSemOrganizacao idioma="es" className="x" podeEscolherOrg />);
    expect(
      screen.getByText(
        "No tienes ninguna organización activa. Elige la organización en el selector de la parte superior.",
      ),
    ).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
  });
});

describe("os chamadores de servidor entregam o sinal derivado de user.is_platform_admin", () => {
  it("NavHub: platform admin sem org (role=null) mostra o seletor, não /get-started", () => {
    render(
      <NavHub
        group="ia"
        isPlatformAdmin
        role={null}
        title="Agente de IA"
        subtitle=""
        modulosLigados={[]}
        capacidadesLigadas={[]}
      />,
    );
    expect(seletorMencionado()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
  });

  it("NavHub CONTROLE — usuário comum sem org (role=null) continua com o link", () => {
    render(
      <NavHub
        group="ia"
        isPlatformAdmin={false}
        role={null}
        title="Agente de IA"
        subtitle=""
        modulosLigados={[]}
        capacidadesLigadas={[]}
      />,
    );
    expect(screen.getByRole("link", { name: "Configurar minha organização" }).getAttribute("href")).toBe(
      "/get-started",
    );
  });

  it("Inbox: platform admin sem org (user.is_platform_admin) mostra o seletor, não /get-started", async () => {
    h.user = { ...h.user, is_platform_admin: true };
    h.org = null;
    render(await InboxPage({ searchParams: Promise.resolve({}) }));
    expect(seletorMencionado()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
  });

  it("Inbox CONTROLE — usuário comum sem org continua com o link", async () => {
    h.user = { ...h.user, is_platform_admin: false };
    h.org = null;
    render(await InboxPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: "Configurar minha organização" }).getAttribute("href")).toBe(
      "/get-started",
    );
  });
});
