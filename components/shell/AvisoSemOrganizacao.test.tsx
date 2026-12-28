/**
 * #6513 — O ADMINISTRADOR DA INSTALAÇÃO NÃO É MANDADO PARA `/get-started`.
 *
 * O estado é o da instalação vazia: uma organização, um usuário,
 * `is_platform_admin = true`, `role = null` (nenhuma `organizations` selecionada).
 * A frase antiga dizia "Configure sua organização ou aceite um convite" e o link
 * "Configurar minha organização" abria `/get-started` — que CRIA outra
 * organização em vez de escolher a que já existe.
 *
 * O seletor do topo NÃO é a saída desse caso (correção do CR de 20/12): o
 * `TenantSwitcher` só lista `user.organizations`, os vínculos da pessoa. Para o
 * platform admin sem membership o menu abre vazio e sobra apenas "Gerenciar
 * organizações" → `/admin/tenants`. Por isso o ramo `podeEscolherOrg` agora diz
 * que a pessoa não pertence a nenhuma organização e oferece o link direto para
 * `/admin/tenants` — e o menu vazio tem teste junto, para a frase e o menu não
 * se desencontrarem de novo.
 *
 * Duas metades, e a segunda pesa igual: com o sinal (`podeEscolherOrg`), a frase
 * aponta `/admin/tenants` e NÃO oferece `/get-started`; sem ele — o usuário comum
 * que realmente precisa da recuperação do primeiro acesso — a frase e o link
 * antigos continuam byte a byte. E os DOIS chamadores de servidor (a Caixa de
 * entrada e o `NavHub` dos hubs) entregam o sinal derivado de
 * `user.is_platform_admin`: um `true` fixo derrubaria o controle, e um sinal
 * ausente derrubaria o caso do administrador.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: {
    id: "user-1",
    idioma: "pt-BR",
    is_platform_admin: false,
    support: null as unknown,
  },
  org: null as null | { orgId: string; role: string },
  /** Estado entregue ao `TenantSwitcher` (`hooks/auth/AuthProvider`). */
  tela: {
    organizations: [] as { organization_id: string; organization_name: string }[],
    is_platform_admin: false,
    support: null as unknown,
    agency_org_ids: [] as string[],
  },
  ativa: null as null | { orgId: string; name: string },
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

// `TenantSwitcher` (componente de cliente) — o menu que a frase prometia.
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => h.tela,
  useActiveOrg: () => h.ativa,
}));
vi.mock("./OrganizationTransitionProvider", () => ({
  useOrganizationTransition: () => ({ begin: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("@/app/actions/shell/setActiveOrg", () => ({ setActiveOrg: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { AvisoSemOrganizacao } from "./AvisoSemOrganizacao";
import { NavHub } from "./NavHub";
import { TenantSwitcher } from "./TenantSwitcher";
import InboxPage from "@/app/app/inbox/page";

afterEach(cleanup);

beforeEach(() => {
  h.user = { id: "user-1", idioma: "pt-BR", is_platform_admin: false, support: null };
  h.org = null;
  h.tela = { organizations: [], is_platform_admin: false, support: null, agency_org_ids: [] };
  h.ativa = null;
});

const avisoDoAdmin = () => screen.getByText(/Você não pertence a nenhuma organização/);
const linkParaGetStarted = () => document.querySelector('a[href="/get-started"]');
const linkParaAdmin = () => document.querySelector('a[href="/admin/tenants"]');

describe("AvisoSemOrganizacao — o caminho do platform admin sem organização", () => {
  it("com podeEscolherOrg, a frase manda para /admin/tenants e NÃO tem link para /get-started", () => {
    render(<AvisoSemOrganizacao idioma="pt-BR" className="x" podeEscolherOrg />);
    expect(avisoDoAdmin()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
    // Nem sob a forma de link nem de texto: a alternativa antiga não sobra.
    expect(screen.queryByText(/Configure sua organização ou aceite um convite/)).toBeNull();
    // O seletor do topo não é a porta deste caso (o menu dele abriria vazio).
    expect(screen.queryByText(/seletor do topo/)).toBeNull();
    expect(screen.queryByText(/Selecionar org/)).toBeNull();
    // A porta que existe é a do link, com o rótulo que o dicionário traduz.
    expect(screen.getByRole("link", { name: "Gerenciar organizações" }).getAttribute("href")).toBe(
      "/admin/tenants",
    );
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
    expect(linkParaAdmin()).toBeNull();
  });

  it("traduz a frase nova quando o idioma é espanhol", () => {
    render(<AvisoSemOrganizacao idioma="es" className="x" podeEscolherOrg />);
    expect(
      screen.getByText(
        "No perteneces a ninguna organización. Abre “Administrar organizaciones” para elegir o crear una.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Administrar organizaciones" }).getAttribute("href")).toBe(
      "/admin/tenants",
    );
    expect(linkParaGetStarted()).toBeNull();
  });
});

describe("o menu do seletor e a frase não se desencontram", () => {
  it("platform admin sem membership: o seletor abre só com 'Gerenciar organizações' → /admin/tenants", async () => {
    const estado = {
      organizations: [],
      is_platform_admin: true,
      support: null,
      agency_org_ids: [],
    };
    // O mesmo estado que dispara o aviso: admin, sem nenhuma organização.
    h.tela = estado;
    h.ativa = null;

    cleanup();
    render(<AvisoSemOrganizacao idioma="pt-BR" className="x" podeEscolherOrg />);
    expect(screen.queryByText(/seletor do topo/)).toBeNull();
    expect(screen.getByRole("link", { name: "Gerenciar organizações" }).getAttribute("href")).toBe(
      "/admin/tenants",
    );

    cleanup();
    render(<TenantSwitcher />);
    // O seletor existe para platform admin mesmo com `organizations` vazio.
    const gatilho = screen.getByTestId("tenant-switcher");
    expect(gatilho.getAttribute("aria-label")).toContain("Selecionar org");
    await userEvent.setup().click(gatilho);

    const menu = await screen.findByRole("menu");
    // Nenhuma organização para clicar: o menu é só a porta de admin.
    expect(within(menu).queryAllByTestId(/^tenant-switcher-item-/)).toHaveLength(0);
    const item = within(menu).getByRole("menuitem", { name: "Gerenciar organizações" });
    expect(item.closest("a")?.getAttribute("href")).toBe("/admin/tenants");
    expect(within(menu).queryByText(/Selecionar org/)).toBeNull();
  });
});

describe("os chamadores de servidor entregam o sinal derivado de user.is_platform_admin", () => {
  it("NavHub: platform admin sem org (role=null) mostra o link de admin, não /get-started", () => {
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
    expect(avisoDoAdmin()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
    expect(linkParaAdmin()).toBeTruthy();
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

  it("Inbox: platform admin sem org (user.is_platform_admin) mostra o link de admin, não /get-started", async () => {
    h.user = { ...h.user, is_platform_admin: true };
    h.org = null;
    render(await InboxPage({ searchParams: Promise.resolve({}) }));
    expect(avisoDoAdmin()).toBeTruthy();
    expect(linkParaGetStarted()).toBeNull();
    expect(linkParaAdmin()).toBeTruthy();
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
