/**
 * FERRAMENTAS EXTERNAS NO MENU DO CRM (#6197).
 *
 * Prova o caminho inteiro sem banco: a empresa configura até 5 itens no mesmo
 * `interface_settings` do menu; link vira item que abre em nova aba, iframe vira
 * `/app/ferramenta/<slug>` com a MESMA moldura/sandbox do módulo conectado e
 * SEM ponte; papel mínimo esconde o item do menu e o ⌘K; sem configuração, a
 * navegação continua idêntica à de antes.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import {
  esquemaDaListaDeFerramentasExternas,
  ferramentaPorSlug,
  ferramentasVisiveis,
  MAX_FERRAMENTAS_EXTERNAS,
  slugDaFerramenta,
  type FerramentaExterna,
} from "@/lib/navigation/ferramentas-externas";
import {
  combinarInterfaces,
  interfaceSettingsSchema,
  lerInterface,
} from "@/lib/navigation/interface";
import { GRUPO_DOS_MODULOS, searchable, sidebarGroups } from "@/lib/navigation/registry";
import { QuadroDoModulo } from "./QuadroDoModulo";

const authRef: {
  user: Pick<AuthUser, "is_platform_admin" | "support">;
  activeOrg: ActiveOrg | null;
} = {
  user: { is_platform_admin: false, support: null },
  activeOrg: null,
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/inbox",
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => authRef,
  usePermission: () => false,
}));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({
  ConnectionHealthDot: () => null,
}));
vi.mock("@/components/shell/ContadorDeCasos", () => ({ ContadorDeCasos: () => null }));
vi.mock("@/components/shell/ContadorDaFila", () => ({ ContadorDaFila: () => null }));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({ ContadorDeTarefas: () => null }));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({ toggleSidebar: vi.fn() }));
vi.mock("@/components/shell/VersionFooter", () => ({ VersionFooter: () => null }));

import { Sidebar } from "@/components/shell/Sidebar";

const SANDBOX_DO_MODULO =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin";

const CONFIGURADAS: FerramentaExterna[] = [
  {
    nome: "Planilha de custos",
    url: "https://planilhas.exemplo.test/painel?aba=1",
    modo: "iframe",
    papelMinimo: "admin",
  },
  {
    nome: "Portal do fornecedor",
    url: "https://portal.exemplo.test/",
    modo: "link",
    papelMinimo: "agent",
  },
];

const SETTINGS = interfaceSettingsSchema.parse({
  preset: "completa",
  ferramentas_externas: CONFIGURADAS,
});

beforeEach(() => {
  authRef.user = { is_platform_admin: false, support: null };
  authRef.activeOrg = {
    orgId: "org-1",
    name: "Empresa Exemplo",
    role: "admin",
    interface_settings: SETTINGS,
  };
});
afterEach(() => cleanup());

describe("o cadastro por empresa valida o que pode virar URL de menu", () => {
  it("aceita nome, https em nova aba ou iframe e papel mínimo; normaliza a URL", () => {
    const parsed = interfaceSettingsSchema.parse({
      preset: "completa",
      ferramentas_externas: [
        { nome: "  Painel  ", url: "https://painel.exemplo.test", modo: "iframe", papelMinimo: "manager" },
      ],
    });
    expect(parsed.ferramentas_externas).toEqual([
      {
        nome: "Painel",
        url: "https://painel.exemplo.test/",
        modo: "iframe",
        papelMinimo: "manager",
      },
    ]);
  });

  it("recusa http, javascript, credencial, fragmento e nome/URL inválidos", () => {
    const casos = [
      { nome: "x", url: "http://painel.exemplo.test" },
      { nome: "x", url: "javascript:alert(1)" },
      { nome: "x", url: "https://user:senha@p.exemplo.test" },
      { nome: "x", url: "https://p.exemplo.test/#aba" },
      { nome: "x", url: "https://p.exemplo.test/a b" },
      { nome: "", url: "https://p.exemplo.test" },
      { nome: "nome\u202e", url: "https://p.exemplo.test" },
    ];
    for (const caso of casos) {
      const r = interfaceSettingsSchema.safeParse({
        preset: "completa",
        ferramentas_externas: [{ ...caso, modo: "link", papelMinimo: "viewer" }],
      });
      expect(r.success, JSON.stringify(caso)).toBe(false);
    }
  });

  it("limita a 5 e recusa nome repetido ou equivalente depois de virar slug", () => {
    const seis = Array.from({ length: MAX_FERRAMENTAS_EXTERNAS + 1 }, (_, i) => ({
      nome: `Ferramenta ${i}`,
      url: `https://p${i}.exemplo.test/`,
      modo: "link",
      papelMinimo: "viewer",
    }));
    expect(esquemaDaListaDeFerramentasExternas.safeParse(seis).success).toBe(false);
    expect(
      esquemaDaListaDeFerramentasExternas.safeParse([
        { nome: "Ação", url: "https://a.exemplo.test/", modo: "link", papelMinimo: "viewer" },
        { nome: "Acao", url: "https://b.exemplo.test/", modo: "link", papelMinimo: "viewer" },
      ]).success,
    ).toBe(false);
    expect(slugDaFerramenta("Ação & Relatórios")).toBe("acao-relatorios");
  });

  it("atravessa lerInterface e combinarInterfaces (empresa), e some quando ausente", () => {
    expect(
      lerInterface({ preset: "completa", ferramentas_externas: CONFIGURADAS }).settings
        .ferramentas_externas,
    ).toEqual(CONFIGURADAS);
    expect(
      combinarInterfaces({ preset: "completa", ferramentas_externas: CONFIGURADAS }, null)
        .ferramentas_externas,
    ).toEqual(CONFIGURADAS);
    const sem = combinarInterfaces({ preset: "completa" }, null);
    expect("ferramentas_externas" in sem).toBe(false);
  });
});

describe("o menu e o ⌘K respeitam o modo e o papel mínimo", () => {
  it("admin vê o link externo em nova aba e o iframe na rota interna", () => {
    const grupo = sidebarGroups(false, "admin", SETTINGS).find(
      (g) => g.group.id === GRUPO_DOS_MODULOS.id,
    );
    expect(grupo?.items).toHaveLength(2);
    expect(grupo?.items[0]).toMatchObject({
      href: "/app/ferramenta/planilha-de-custos",
      label: "Planilha de custos",
    });
    expect(grupo?.items[0]?.externo).toBeUndefined();
    expect(grupo?.items[1]).toMatchObject({
      href: "https://portal.exemplo.test/",
      label: "Portal do fornecedor",
      externo: true,
    });
  });

  it("gerente não vê o item administrativo; atendente vê o link de agente; viewer não vê grupo", () => {
    const gerente = sidebarGroups(false, "manager", SETTINGS).find(
      (g) => g.group.id === GRUPO_DOS_MODULOS.id,
    );
    expect(gerente?.items.map((i) => i.href)).toEqual(["https://portal.exemplo.test/"]);
    expect(gerente?.items.every((i) => i.label !== "Planilha de custos")).toBe(true);

    const atendente = sidebarGroups(false, "agent", SETTINGS).find(
      (g) => g.group.id === GRUPO_DOS_MODULOS.id,
    );
    expect(atendente?.items.map((i) => i.href)).toEqual(["https://portal.exemplo.test/"]);

    expect(
      sidebarGroups(false, "viewer", SETTINGS).some((g) => g.group.id === GRUPO_DOS_MODULOS.id),
    ).toBe(false);
  });

  it("sem nenhuma ferramenta visível, sidebar e ⌘K continuam idênticos a antes", () => {
    const vazio = interfaceSettingsSchema.parse({ preset: "completa" });
    for (const role of ["viewer", "agent", "manager", "admin"] as const) {
      expect(sidebarGroups(false, role, vazio)).toEqual(sidebarGroups(false, role));
      expect(searchable(false, role, vazio)).toEqual(searchable(false, role));
    }
  });

  it("a rota do iframe só entrega ferramenta visível, do modo iframe e com slug válido", () => {
    expect(
      ferramentaPorSlug(CONFIGURADAS, "planilha-de-custos", false, "admin")?.url,
    ).toBe("https://planilhas.exemplo.test/painel?aba=1");
    expect(ferramentaPorSlug(CONFIGURADAS, "planilha-de-custos", false, "manager")).toBeNull();
    expect(ferramentaPorSlug(CONFIGURADAS, "portal-do-fornecedor", false, "admin")).toBeNull();
    expect(ferramentaPorSlug(CONFIGURADAS, "../planilha-de-custos", false, "admin")).toBeNull();
    expect(
      ferramentasVisiveis(CONFIGURADAS, true, null).map((f) => f.nome),
    ).toEqual(["Planilha de custos", "Portal do fornecedor"]);
  });
});

describe("a moldura da ferramenta externa reusa a do módulo, sem ponte", () => {
  it("iframe tem a mesma sandbox, sem referrer, allow vazio, URL e aviso de bloqueio", () => {
    const ferramenta = CONFIGURADAS[0]!;
    const { container } = render(
      <IdiomaProvider locale="pt-BR">
        <QuadroDoModulo ferramenta={ferramenta} />
      </IdiomaProvider>,
    );
    const iframe = container.querySelector("iframe");
    expect(iframe?.getAttribute("sandbox")).toBe(SANDBOX_DO_MODULO);
    expect(iframe?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe?.getAttribute("allow")).toBe("");
    expect(iframe?.getAttribute("src")).toBe(ferramenta.url);
    expect(iframe?.getAttribute("title")).toBe(ferramenta.nome);

    const novaAba = screen.getByRole("link", { name: "Abrir em nova aba" });
    expect(novaAba.getAttribute("href")).toBe(ferramenta.url);
    expect(novaAba.getAttribute("target")).toBe("_blank");
    expect(novaAba.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByRole("note").textContent).toContain("bloqueando");
  });

  it("o Sidebar desenha link externo como <a> em nova aba e iframe como rota interna", () => {
    render(<Sidebar collapsed={false} />);
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });

    const externo = within(nav).getByRole("link", { name: /Portal do fornecedor/ });
    expect(externo.tagName).toBe("A");
    expect(externo.getAttribute("href")).toBe("https://portal.exemplo.test/");
    expect(externo.getAttribute("target")).toBe("_blank");
    expect(externo.getAttribute("rel")).toBe("noopener noreferrer");
    expect(externo.getAttribute("data-ferramenta-externa-link")).not.toBeNull();

    const quadro = within(nav).getByRole("link", { name: "Planilha de custos" });
    expect(quadro.getAttribute("href")).toBe("/app/ferramenta/planilha-de-custos");
    expect(quadro.getAttribute("target")).toBeNull();
  });

  it("no Sidebar, papel sem permissão não vê o item", () => {
    authRef.activeOrg = {
      orgId: "org-1",
      name: "Empresa Exemplo",
      role: "viewer",
      interface_settings: SETTINGS,
    } as ActiveOrg;
    render(<Sidebar collapsed={false} />);
    expect(screen.queryByText("Portal do fornecedor")).toBeNull();
    expect(screen.queryByText("Planilha de custos")).toBeNull();
  });
});
