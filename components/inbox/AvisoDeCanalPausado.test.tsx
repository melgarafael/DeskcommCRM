/**
 * #6216: o Inbox diz que há conversa escondida por canal pausado.
 *
 * Monta o `InboxLayout` DE VERDADE, com a rede trocada: a faixa isolada passaria
 * mesmo que ninguém a pusesse na tela, que é o defeito relatado.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const ROTA = "/api/v1/conversations/ocultas-por-pausa";

const cena = vi.hoisted(() => ({
  canais: [] as unknown[],
  ocultas: [] as string[],
  papel: "admin",
  usuario: { id: "u-1" } as Record<string, unknown>,
}));

const get = vi.fn(async (url: string) => {
  if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  if (url.startsWith("/api/v1/conversations/counts")) return { data: {} };
  if (url === ROTA) return { data: { canais: cena.ocultas } };
  if (url === "/api/v1/channel-sessions") return { data: cena.canais };
  if (url.startsWith("/api/v1/conversations?")) return { data: [], meta: { has_more: false, cursor: null } };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: cena.usuario, activeOrg: { orgId: ORG, role: cena.papel } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { InboxLayout } from "@/components/inbox/InboxLayout";
import { CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";

function canal(id: string, nome: string, pausado: boolean, provider?: string) {
  return { id, display_name: nome, phone_number: null, provider, status: "WORKING", metadata: { disabled: pausado } };
}

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <InboxLayout />
    </QueryClientProvider>,
  );
}

const pediu = (url: string) => get.mock.calls.some(([u]) => u === url);

describe("Inbox com canal pausado (#6216)", () => {
  beforeEach(() => {
    get.mockClear();
    window.history.replaceState(null, "", "/app/inbox");
    cena.canais = [canal("c-1", "Vendas", true), canal("c-2", "Suporte", false)];
    cena.ocultas = ["c-1"];
    cena.papel = "admin";
    cena.usuario = { id: "u-1" };
  });

  it("com conversa oculta, nomeia o canal e leva quem administra a Conexões", async () => {
    montar();
    const faixa = await screen.findByTestId("aviso-de-canal-pausado");
    expect(faixa.textContent).toContain("O canal Vendas está pausado.");
    expect(faixa.textContent).toContain("Nada foi apagado");
    expect(faixa.textContent).not.toContain("Suporte");
    expect(screen.getByRole("link", { name: "Retomar em Conexões" }).getAttribute("href")).toBe("/app/connections");
  });

  it("sem canal pausado, a faixa não aparece e a rota nem é chamada", async () => {
    cena.canais = [canal("c-1", "Vendas", false)];
    montar();
    await waitFor(() => expect(pediu("/api/v1/channel-sessions")).toBe(true));
    await screen.findByText(/Sem conversas/);
    expect(screen.queryByTestId("aviso-de-canal-pausado")).toBeNull();
    expect(pediu(ROTA)).toBe(false);
  });

  it("canal pausado sem conversa para esta pessoa: a faixa não aparece", async () => {
    cena.ocultas = [];
    montar();
    await waitFor(() => expect(pediu(ROTA)).toBe(true));
    await screen.findByText(/Sem conversas/);
    expect(screen.queryByTestId("aviso-de-canal-pausado")).toBeNull();
  });

  it.each(["agent", "manager", "viewer"])("%s vê o aviso, sem link que daria 403", async (papel) => {
    cena.papel = papel;
    montar();
    const faixa = await screen.findByTestId("aviso-de-canal-pausado");
    expect(faixa.textContent).toContain("Peça a quem administra para retomar o canal em Conexões.");
    expect(faixa.querySelector("a, button")).toBeNull();
  });

  it("plataforma só com leitura também não recebe o link", async () => {
    cena.papel = "viewer";
    cena.usuario = { id: "u-1", is_platform_admin: true, platform_admin_scope: "support_readonly" };
    montar();
    const faixa = await screen.findByTestId("aviso-de-canal-pausado");
    expect(faixa.querySelector("a, button")).toBeNull();
  });

  it("rede social leva à aba dela; muitos canais viram três nomes e o resto", async () => {
    cena.canais = ["A", "B", "C", "D", "E"].map((n) => canal(n, n, true, CHANNEL_PROVIDER_SOCIAL));
    cena.ocultas = ["A", "B", "C", "D", "E"];
    montar();
    const faixa = await screen.findByTestId("aviso-de-canal-pausado");
    expect(faixa.textContent).toContain("Canais pausados: A, B, C +2.");
    expect(screen.getByRole("link", { name: "Retomar em Conexões" }).getAttribute("href")).toBe(
      "/app/connections?aba=sociais",
    );
  });
});
