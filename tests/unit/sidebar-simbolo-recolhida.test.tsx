/**
 * Issue #5591 — com a barra recolhida, o trilho de 64px mostra o SÍMBOLO da
 * marca da instalação (o ícone da aba subido em Administração › Marca), e não a
 * primeira letra do nome.
 *
 * O dado já existe e já tem dono: `platform_branding.favicon_path` (migration
 * 0443) é o ícone da aba, que hoje só chega ao `<head>` por `iconeDaAba`
 * (`app/layout.tsx`). Estes casos medem o COMPORTAMENTO da barra, não a
 * presença de símbolo no arquivo:
 *
 *  - recolhida COM símbolo: desenha a imagem e NÃO a inicial;
 *  - recolhida SEM símbolo: continua a inicial de hoje (regressão e guarda de
 *    vacuidade do caso acima);
 *  - aberta com símbolo: o lugar é do logotipo/nome, o símbolo não aparece;
 *  - organização com marca própria: a inicial DELA, nunca o símbolo do
 *    revendedor — recolher o menu não pode trocar a marca do cliente.
 *
 * A pureza de `simboloDaMarca` (o mesmo arquivo do ícone da aba, `null` sem
 * arquivo) mora em `tests/unit/branding-simbolo-da-marca.test.ts`; a costura do
 * layout raiz é conferida no fim deste arquivo.
 */
import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { Sidebar } from "@/components/shell/Sidebar";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import type { Branding } from "@/lib/branding";
import { MarcaDaInstalacaoProvider } from "@/lib/branding/contexto";

const RAIZ = process.cwd();

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ prefetch: vi.fn() }),
}));
vi.mock("@/app/actions/shell/toggleSidebar", () => ({ toggleSidebar: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/components/connections/ConnectionHealthDot", () => ({
  ConnectionHealthDot: () => null,
}));
vi.mock("@/components/shell/ContadorDeCasos", () => ({ ContadorDeCasos: () => null }));
vi.mock("@/components/shell/ContadorDaFila", () => ({ ContadorDaFila: () => null }));
vi.mock("@/components/shell/ContadorDeTarefas", () => ({ ContadorDeTarefas: () => null }));
vi.mock("@/components/shell/VersionFooter", () => ({ VersionFooter: () => null }));

const SIMBOLO =
  "https://storage.exemplo.test/storage/v1/object/public/marca/platform/00000000-0000-4000-8000-0000000000ff.png";

/**
 * A marca da instalação como o SERVIDOR a entrega ao provedor. `logoUrl: null`
 * porque, com logo, a barra aberta desenha a imagem no lugar do nome e os casos
 * de nome não mediriam nada.
 */
let marcaDaInstalacao: Branding = {
  name: "CRM FLUXO",
  logoUrl: null,
  initial: "C",
};

function renderSidebar(props: { collapsed: boolean }) {
  return render(
    <MarcaDaInstalacaoProvider marca={marcaDaInstalacao}>
      <Sidebar collapsed={props.collapsed} />
    </MarcaDaInstalacaoProvider>,
  );
}

const usuario = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@exemplo.test",
  is_platform_admin: false,
  organizations: [],
} as unknown as AuthUser;

const org = {
  orgId: "00000000-0000-4000-8000-0000000000aa",
  name: "Loja da Ana",
  role: "admin",
} as ActiveOrg;

let contexto: { user: AuthUser; activeOrg: ActiveOrg | null } = { user: usuario, activeOrg: org };
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => contexto }));

const simbolo = () => document.querySelector("[data-simbolo-da-marca]");

afterEach(() => {
  cleanup();
  marcaDaInstalacao = { name: "CRM FLUXO", logoUrl: null, initial: "C" };
  contexto = { user: usuario, activeOrg: org };
});

describe("barra recolhida — o símbolo da marca no lugar da inicial (#5591)", () => {
  it("recolhida com ícone da aba: desenha o símbolo e NÃO a inicial", () => {
    marcaDaInstalacao = { ...marcaDaInstalacao, simboloUrl: SIMBOLO };
    renderSidebar({ collapsed: true });

    const img = simbolo();
    expect(img, "a barra recolhida deveria desenhar o símbolo da marca").not.toBeNull();
    expect(img?.getAttribute("src")).toBe(SIMBOLO);
    // A ausência importa tanto quanto a presença: um trilho que desenhasse as
    // duas coisas passaria só na asserção de cima e estaria errado — 64px não
    // comportam imagem e letra.
    expect(screen.queryByText("C")).toBeNull();
  });

  it("recolhida SEM ícone subido: continua a inicial de hoje", () => {
    marcaDaInstalacao = { ...marcaDaInstalacao, simboloUrl: null };
    renderSidebar({ collapsed: true });

    expect(simbolo()).toBeNull();
    expect(screen.getByText("C")).toBeTruthy();
  });

  it("aberta: o lugar é do logotipo/nome — o símbolo não aparece", () => {
    marcaDaInstalacao = { ...marcaDaInstalacao, simboloUrl: SIMBOLO };
    renderSidebar({ collapsed: false });

    expect(simbolo()).toBeNull();
    expect(screen.getByText("CRM FLUXO")).toBeTruthy();
  });

  it("organização com marca própria: a inicial DELA, nunca o símbolo do revendedor", () => {
    // White-label: o símbolo é da INSTALAÇÃO. Desenhá-lo ao lado do nome de um
    // cliente de revendedor misturaria as duas marcas justamente quando o menu
    // recolhe — e a barra aberta já mostra a marca da organização.
    marcaDaInstalacao = { ...marcaDaInstalacao, simboloUrl: SIMBOLO };
    contexto = { user: usuario, activeOrg: { ...org, marca: { nome: "Loja da Ana" } } };
    renderSidebar({ collapsed: true });

    expect(simbolo()).toBeNull();
    expect(screen.getByText("L")).toBeTruthy();
    expect(screen.queryByText("C")).toBeNull();
  });
});

/**
 * A costura do layout raiz: o símbolo tem de sair da LINHA CRUA do banco —
 * `favicon_path`, o mesmo campo que alimenta o `<head>` — e não de uma coluna
 * nova nem de uma segunda consulta. Sem esta passagem, o componente fica com
 * `simboloUrl` indefinido em produção e todos os casos acima passam por prop
 * de teste, que é a mentira clássica.
 */
describe("a costura do símbolo no layout raiz", () => {
  it("entrega `simboloUrl` ao provedor a partir de `linha.favicon_path`", () => {
    const layout = fs.readFileSync(path.join(RAIZ, "app/layout.tsx"), "utf8");
    expect(layout).toMatch(/simboloUrl:\s*simboloDaMarca\(linha\?\.favicon_path\)/);
  });
});
