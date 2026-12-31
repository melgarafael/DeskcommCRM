import { isValidElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
// Carrega a árvore junto com o arquivo. Cada caso mede a execução com seu próprio acesso.
import AppLayout from "@/app/app/layout";

// A promessa do #6111 é "empresa sem o módulo não vê nada": a janela flutuante
// só monta com a capacidade ligada, papel manager+ e sessão que não é só
// leitura. Esse portão mora no layout de `/app`, e sem este arquivo tirar a
// condição da capacidade passava verde (sabotagem S4 da triagem).
const estado = vi.hoisted(() => ({
  capacidades: [] as string[],
  role: "manager",
  support: null as unknown,
}));
const adminClient = {
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: { onboarded_at: "2026-01-01", status: "active", settings: null },
          error: null,
        }),
      }),
    }),
  }),
};
const Marcador = vi.hoisted(() => () => null);
vi.mock("@/components/assistente-gerencial/AssistenteFlutuante", () => ({ AssistenteFlutuante: Marcador }));
vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesLigadas: () => estado.capacidades }));
vi.mock("@/lib/channels/health", () => ({ listarConexoesCaidas: async () => [] }));
// Sem este dublê a leitura da rede social vai à rede de verdade e cada caso
// espera ~7 s pelo `fetch failed`.
vi.mock("@/lib/channels/social/em-uso", () => ({ redeSocialEmUso: async () => false }));
vi.mock("@/lib/pagamentos/em-uso", () => ({ recebimentoConectado: async () => false }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => adminClient }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({
    id: "user-1", idioma: "pt-BR", is_platform_admin: false, support: estado.support, organizations: [],
  }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: estado.role, interface_settings: null }),
  isMfaEnrolled: async () => true,
  exigirProvaDeMfa: async () => {},
  requiresMfa: async () => false,
}));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: async () => false }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw new Error(`redirect:${destino}`);
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock("@/lib/branding/instalacao", () => ({ marcaDaInstalacao: async () => ({}) }));
vi.mock("@/lib/branding/organizacao", () => ({
  resolverMarcaDaOrganizacao: () => ({
    name: "Deskcomm", logoUrl: null, cor: "#000000",
    origens: { nome: "instalacao", logoUrl: "instalacao", cor: "instalacao" },
  }),
}));

// O layout é um componente de servidor: o que ele devolve é a árvore de
// elementos, sem renderizar os filhos. Basta procurar o elemento na árvore.
function montaAssistente(no: ReactNode): boolean {
  if (Array.isArray(no)) return no.some(montaAssistente);
  if (!isValidElement(no)) return false;
  if (no.type === Marcador) return true;
  return montaAssistente((no.props as { children?: ReactNode }).children);
}

async function layout() {
  return montaAssistente(await AppLayout({ children: null }));
}

beforeEach(() => {
  estado.capacidades = ["assistente_do_crm"];
  estado.role = "manager";
  estado.support = null;
});

describe("layout de /app × assistente flutuante", () => {
  it("empresa sem a capacidade assistente_do_crm não monta a janela", async () => {
    estado.capacidades = [];
    expect(await layout()).toBe(false);
  });

  it("papel agent não monta a janela", async () => {
    estado.role = "agent";
    expect(await layout()).toBe(false);
  });

  it("acompanhamento somente leitura não monta a janela", async () => {
    estado.support = {
      agency_id: "ag-1", organization_id: "org-1", name: "Org", expires_at: "2099-01-01T00:00:00Z",
      access_mode: "support_readonly", status: "active",
    };
    expect(await layout()).toBe(false);
  });

  it("CONTROLE: capacidade ligada e manager monta a janela", async () => {
    expect(await layout()).toBe(true);
  });
});
