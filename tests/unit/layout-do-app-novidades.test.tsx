/**
 * O `onboarded_at` DA ORGANIZAÇÃO CHEGA AO MODAL DE NOVIDADES.
 *
 * O modal não abre em instalação nova, e quem decide o que é "nova" é a data que o
 * `AppLayout` passa em `empresaConfiguradaEm`. Sem essa ligação a prop chegaria
 * sempre `null` e ninguém sem registro veria o aviso. Em sessão de suporte o modal
 * nem é montado.
 *
 * A medida é feita sobre a ÁRVORE que o layout devolve, sem renderizar nada. Mesma
 * técnica de `layout-do-app-modal-da-atualizacao.test.tsx`, mas pelo ramo COM
 * organização ativa, que é o que lê `organizations`.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NovidadesModal } from "@/components/shell/NovidadesModal";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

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
}));
vi.mock("@/lib/channels/health", () => ({ listarConexoesCaidas: vi.fn(async () => []) }));
vi.mock("@/lib/instalacao/modulos", () => ({
  modulosLigados: async () => [],
  moduloLigadoComMemo: async () => false,
  moduloLigadoComMemoPositivo: async () => false,
  estadoDoModuloComMemoPositivo: async () => "desligado",
}));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacao: async () => ({}) }));
vi.mock("@/lib/branding/organizacao", () => ({
  resolverMarcaDaOrganizacao: () => ({
    name: "Deskcomm",
    logoUrl: null,
    cor: "#000000",
    origens: { nome: "instalacao", logoUrl: "instalacao", cor: "instalacao" },
  }),
}));

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";

const estado = vi.hoisted(() => ({
  configuradaEm: null as string | null,
  suporte: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({
    id: USER_ID,
    idioma: "pt-BR",
    is_platform_admin: false,
    support: estado.suporte,
    organizations: [],
  }),
  resolveActiveOrg: async () => ({ orgId: ORG_ID, role: "viewer", interface_settings: null }),
  isMfaEnrolled: async () => false,
  exigirProvaDeMfa: async () => {},
  requiresMfa: async () => false,
}));

/** PostgREST de mentira: consulta encadeável que devolve a linha da tabela pedida. */
function clienteFalso(linhas: Record<string, unknown>) {
  return {
    from(tabela: string) {
      const resposta = async (unica: boolean) => ({
        data: unica ? (linhas[tabela] ?? null) : (linhas[tabela] ?? []),
        error: null,
      });
      const consulta: Record<string, unknown> = {};
      for (const metodo of ["select", "eq", "is", "order", "limit", "in"]) {
        consulta[metodo] = () => consulta;
      }
      consulta.maybeSingle = () => resposta(true);
      consulta.then = (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) =>
        resposta(false).then(ok, falha);
      return consulta;
    },
  };
}

/** Todos os elementos da árvore, em profundidade (sem renderizar componente nenhum). */
function elementos(no: ReactNode, achados: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(no)) {
    for (const filho of no) elementos(filho, achados);
    return achados;
  }
  if (!isValidElement(no)) return achados;
  achados.push(no);
  elementos((no.props as { children?: ReactNode }).children, achados);
  return achados;
}

async function modalDeNovidades() {
  const { default: AppLayout } = await import("@/app/app/layout");
  return elementos(await AppLayout({ children: null })).find((e) => e.type === NovidadesModal);
}

beforeEach(() => {
  vi.clearAllMocks();
  estado.configuradaEm = null;
  estado.suporte = null;
  const banco = () =>
    clienteFalso({
      organizations: { onboarded_at: estado.configuradaEm, status: "active", settings: null },
      // Entrou por convite: sem `onboarded_at`, segue para o CRM em vez do assistente.
      user_organizations: { invited_by: "33333333-3333-4333-8333-333333333333" },
    });
  vi.mocked(createClient).mockImplementation(
    async () => banco() as unknown as Awaited<ReturnType<typeof createClient>>,
  );
  vi.mocked(createAdminClient).mockImplementation(
    () => banco() as unknown as ReturnType<typeof createAdminClient>,
  );
});

describe("AppLayout — o modal de novidades", () => {
  it("o `onboarded_at` do banco chega à prop `empresaConfiguradaEm`", async () => {
    estado.configuradaEm = "2026-03-01T12:00:00+00:00";
    const modal = await modalDeNovidades();
    expect(modal, "o modal não foi montado").toBeDefined();
    expect(modal?.props).toMatchObject({ empresaConfiguradaEm: "2026-03-01T12:00:00+00:00" });
  });

  it("organização sem onboarding (quem entrou por convite): a prop é `null`", async () => {
    const modal = await modalDeNovidades();
    expect(modal, "o modal não foi montado").toBeDefined();
    expect(modal?.props).toMatchObject({ empresaConfiguradaEm: null });
  });

  it("sessão de suporte não monta o modal", async () => {
    estado.configuradaEm = "2026-03-01T12:00:00+00:00";
    estado.suporte = {
      agency_id: "a",
      organization_id: ORG_ID,
      name: "Cliente sintético",
      expires_at: "2099-01-01T00:00:00.000Z",
      access_mode: "support_readonly",
    };
    expect(await modalDeNovidades()).toBeUndefined();
  });
});
