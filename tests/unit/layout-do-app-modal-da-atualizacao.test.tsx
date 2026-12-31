/**
 * O MODAL DA ATUALIZAÇÃO AGENDADA E O PORTÃO DE MFA.
 *
 * O `AppLayout` SEMPRE monta `<AtualizacaoAgendadaModal />` para o `/app` e passa
 * `mfaPendente` verdadeiro a quem está diante do cadastro obrigatório de MFA ainda
 * não feito (`needsMfaGate` sem `enrolled`): o modal trava essa decisão no primeiro
 * render e não abre por cima da tela (e dos códigos de recuperação) que a pessoa
 * precisa concluir. Quem exige MFA e JÁ cadastrou recebe `mfaPendente` falso. A
 * faixa (`AtualizacaoAgendadaBanner`) continua montada nos dois casos, e o modal
 * recebe `suporte` verdadeiro em sessão de suporte. O comportamento da trava está em
 * `components/app/AtualizacaoAgendadaModal.test.tsx`.
 *
 * A medida é feita sobre a ÁRVORE que o layout devolve, sem renderizar nada:
 * procura-se o elemento pelo tipo. Mesma técnica e mesmas costuras (mocks) de
 * `casca-do-app-sem-idas-em-fila.test.tsx`.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AtualizacaoAgendadaBanner } from "@/components/app/AtualizacaoAgendadaBanner";
import { AtualizacaoAgendadaModal } from "@/components/app/AtualizacaoAgendadaModal";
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

const estado = vi.hoisted(() => ({
  exigeMfa: false,
  mfaCadastrado: false,
  suporte: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({
    id: USER_ID,
    idioma: "pt-BR",
    is_platform_admin: true,
    support: estado.suporte,
    organizations: [],
  }),
  // Sem organização ativa: o layout cai no ramo curto, que só pergunta pelo MFA.
  resolveActiveOrg: async () => null,
  isMfaEnrolled: async () => estado.mfaCadastrado,
  exigirProvaDeMfa: async () => {},
  requiresMfa: async () => estado.exigeMfa,
}));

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

async function montar() {
  const { default: AppLayout } = await import("@/app/app/layout");
  return elementos(await AppLayout({ children: null }));
}

beforeEach(() => {
  vi.clearAllMocks();
  estado.exigeMfa = false;
  estado.mfaCadastrado = false;
  estado.suporte = null;
  vi.mocked(createClient).mockResolvedValue({
    from: () => ({
      select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }),
    }),
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  vi.mocked(createAdminClient).mockReturnValue({} as ReturnType<typeof createAdminClient>);
});

describe("AppLayout — o modal da atualização agendada", () => {
  it("usuário comum: o modal e a faixa estão na árvore, e o modal não é de suporte", async () => {
    const arvore = await montar();
    const modal = arvore.find((e) => e.type === AtualizacaoAgendadaModal);
    expect(modal, "o modal não foi montado").toBeDefined();
    expect(modal?.props).toMatchObject({ suporte: false, mfaPendente: false });
    expect(arvore.some((e) => e.type === AtualizacaoAgendadaBanner)).toBe(true);
  });

  it("com o cadastro obrigatório de MFA na frente: modal montado com `mfaPendente`, e a faixa continua", async () => {
    estado.exigeMfa = true;
    const arvore = await montar();
    const modal = arvore.find((e) => e.type === AtualizacaoAgendadaModal);
    expect(modal, "o modal tem de ficar sempre montado").toBeDefined();
    expect(modal?.props).toMatchObject({ mfaPendente: true });
    expect(arvore.some((e) => e.type === AtualizacaoAgendadaBanner)).toBe(true);
  });

  it("papel que exige MFA e JÁ cadastrou (o admin da plataforma): `mfaPendente` falso", async () => {
    estado.exigeMfa = true;
    estado.mfaCadastrado = true;
    const arvore = await montar();
    const modal = arvore.find((e) => e.type === AtualizacaoAgendadaModal);
    expect(modal?.props).toMatchObject({ mfaPendente: false });
    expect(arvore.some((e) => e.type === AtualizacaoAgendadaBanner)).toBe(true);
  });

  it("sessão de suporte: o modal recebe `suporte` verdadeiro (e ele mesmo se cala)", async () => {
    estado.suporte = {
      agency_id: "a",
      organization_id: "o",
      name: "Cliente sintético",
      expires_at: "2099-01-01T00:00:00.000Z",
      access_mode: "support_readonly",
    };
    const arvore = await montar();
    const modal = arvore.find((e) => e.type === AtualizacaoAgendadaModal);
    expect(modal?.props).toMatchObject({ suporte: true });
  });
});
