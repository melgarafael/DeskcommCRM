// @vitest-environment jsdom
/**
 * A CASCA DO `/app` SÓ MONTA OS RECADOS PARA QUEM OS VÊ.
 *
 * O canal de recados fala só com quem administra a instalação. A decisão é do
 * servidor, no `AppLayout`: o resultado de `recadosNoCabecalho(user)` vira duas
 * coisas — a `<FaixaDeRecado />` na pilha do topo, e a prop `recados` da casca,
 * que a casca repassa ao topo, onde mora o ícone. Para quem não vê, nenhuma das
 * duas pode existir: montar e esconder faria o navegador de quem atende pedir
 * `/api/v1/system/recados`, e a rota responderia 403 a cada tela.
 *
 * Aqui o `AppLayout` de verdade roda com `podeVerRecados` e
 * `recadosNoCabecalho` de verdade; o que varia é a pessoa, a chave pública do
 * canal e as linhas de `platform_config`. A árvore devolvida é percorrida atrás
 * da faixa, e a casca que ela traz é renderizada para ver o que chega ao topo.
 * (Do topo ao ícone, quem prova é `components/shell/TopBar.celular.test.tsx`.)
 */
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  usuario: null as unknown,
  canalAtivo: true,
  linhas: new Map<string, string>(),
  leituras: 0,
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`redirect inesperado para ${destino}`);
  },
  usePathname: () => "/app/inbox",
}));
vi.mock("@/lib/channels/health", () => ({ listarConexoesCaidas: vi.fn(async () => []) }));
vi.mock("@/lib/instalacao/modulos", () => ({
  modulosLigados: async () => [],
  moduloLigadoComMemo: async () => false,
  moduloLigadoComMemoPositivo: async () => false,
  estadoDoModuloComMemoPositivo: async () => "desligado",
}));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("@/lib/branding/instalacao", () => ({
  marcaDaInstalacao: async () => ({}),
  marcaDaInstalacaoOuErro: async () => null,
}));
vi.mock("@/lib/branding/atalhos-do-menu-leitura", () => ({ atalhosDoMenu: async () => [] }));
// Sem organização ativa: o ramo curto do layout, que chega à casca sem ler a organização.
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => h.usuario,
  resolveActiveOrg: async () => null,
  isMfaEnrolled: async () => false,
  exigirProvaDeMfa: async () => {},
  requiresMfa: async () => false,
}));

// O canal: a chave pública (ativo ou dormente) e as linhas das chaves em `platform_config`.
vi.mock("@/lib/recados/chaves", () => ({
  canalAtivo: () => h.canalAtivo,
  chavesEmVigor: () => (h.canalAtivo ? [{ id: "TESTE", papel: "uso", spki: "" }] : []),
}));
vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async (chaves: readonly string[]) => {
    h.leituras += 1;
    return new Map([...h.linhas].filter(([chave]) => chaves.includes(chave)));
  },
  gravarLinhasDaInstalacao: async () => true,
  gravarSeAusente: async () => null,
  trocarLinhaDaInstalacao: async () => true,
  voltarAoAmbiente: async () => ({ ok: true }),
}));

// A casca de verdade, sem as peças que não decidem nada aqui. O topo vira uma
// marca que diz o que recebeu.
vi.mock("@/components/shell/TopBar", () => ({
  TopBar: ({ recados = false }: { recados?: boolean }) => <header data-testid="topo" data-recados={String(recados)} />,
}));
vi.mock("@/components/shell/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("@/components/shell/BarraInferior", () => ({ BarraInferior: () => null }));
vi.mock("@/components/shell/BarraDeProgressoNavegacao", () => ({ BarraDeProgressoNavegacao: () => null }));
vi.mock("@/hooks/atendimento/useSinalDePresenca", () => ({ useSinalDePresenca: () => {} }));
vi.mock("@/hooks/notifications/useInboundMessageAlerts", () => ({ useInboundMessageAlerts: () => {} }));
vi.mock("@/hooks/calls/useInboundCallAlerts", () => ({ useInboundCallAlerts: () => {} }));
vi.mock("@/hooks/notifications/useCrmAlerts", () => ({ useCrmAlerts: () => {} }));
vi.mock("@/lib/notifications/notify_open", () => ({ useNotifyOpenFromServiceWorker: () => {} }));
vi.mock("@/lib/notifications/service_worker", () => ({ ensureNotifyServiceWorker: async () => null }));

import { AppShell } from "@/app/app/_components/AppShell";
import AppLayout from "@/app/app/layout";
import { FaixaDeRecado } from "@/components/recados/FaixaDeRecado";
import { ProvedorDaOcupacaoDoRodape } from "@/lib/ui/rodape-ocupado";

const DONO = { id: "dono", idioma: "pt-BR", is_platform_admin: true, platform_admin_scope: "full", support: null, organizations: [] };
const SESSAO_DE_SUPORTE = {
  agency_id: null,
  organization_id: "22222222-2222-4222-8222-222222222222",
  name: "Cliente",
  expires_at: "2027-01-12T15:00:00.000Z",
  access_mode: "full",
};

/** Todo elemento da árvore que o layout devolveu, sem renderizar nenhum. */
function elementos(no: unknown): ReactElement[] {
  if (Array.isArray(no)) return no.flatMap(elementos);
  if (!isValidElement(no)) return [];
  return [no, ...elementos((no.props as { children?: unknown }).children)];
}

/** O que a casca entrega a esta pessoa: a faixa do topo e o que chega ao cabeçalho. */
async function cascaDe(usuario: unknown): Promise<{ faixa: boolean; icone: boolean }> {
  h.usuario = usuario;
  const arvore = elementos(await AppLayout({ children: null }));
  const casca = arvore.find((elemento) => elemento.type === AppShell);
  if (!casca) throw new Error("o layout não devolveu a casca");
  render(<ProvedorDaOcupacaoDoRodape>{casca}</ProvedorDaOcupacaoDoRodape>);
  return {
    faixa: arvore.some((elemento) => elemento.type === FaixaDeRecado),
    icone: screen.getByTestId("topo").dataset.recados === "true",
  };
}

beforeEach(() => {
  h.canalAtivo = true;
  h.linhas.clear();
  h.leituras = 0;
});

afterEach(cleanup);

describe("a casca do /app e os recados", () => {
  it("o dono da instalação, com o canal ligado, recebe a faixa e o ícone", async () => {
    expect(await cascaDe(DONO)).toEqual({ faixa: true, icone: true });
  });

  it.each([
    ["quem atende", { ...DONO, is_platform_admin: false, platform_admin_scope: null }],
    ["o administrador de uma organização", { ...DONO, is_platform_admin: false, platform_admin_scope: null, role: "admin" }],
    ["o platform admin só de leitura", { ...DONO, platform_admin_scope: "support_readonly" }],
    ["o dono dentro de uma sessão de suporte", { ...DONO, support: SESSAO_DE_SUPORTE }],
  ])("%s não recebe nem a faixa nem o ícone — e o banco nem é lido", async (_quem, usuario) => {
    expect(await cascaDe(usuario)).toEqual({ faixa: false, icone: false });
    expect(h.leituras).toBe(0);
  });

  it("canal dormente (sem chave pública): nem o dono recebe, e o banco nem é lido", async () => {
    h.canalAtivo = false;
    expect(await cascaDe(DONO)).toEqual({ faixa: false, icone: false });
    expect(h.leituras).toBe(0);
  });

  it("o dono que desligou tudo não recebe faixa nem ícone; com um tipo ligado, recebe", async () => {
    h.linhas.set("RECADOS_GERAL", "desligado");
    expect(await cascaDe(DONO)).toEqual({ faixa: false, icone: false });
    cleanup();
    h.linhas.set("RECADOS_GERAL", "ligado");
    h.linhas.set("RECADOS_OPORTUNIDADES", "desligado");
    expect(await cascaDe(DONO)).toEqual({ faixa: true, icone: true });
  });
});
