import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

/**
 * INBOX EM TRILHO (issue #5977) — o layout de EXTENSÃO aplicado na tela.
 *
 * O contrato puro (`tests/unit/layout-de-extensao.test.ts`) prova que a escolha
 * aplica e que removê-la volta ao padrão. Este arquivo mede a outra ponta: com
 * `layoutDeExtensao="inbox-em-trilho"` vindo do servidor, a MESMA Inbox nasce
 * com a ficha recolhida no trilho de 2.75rem e o marcador
 * `data-layout-de-extensao`; sem layout (ou com o layout removido), nasce com a
 * ficha aberta e sem marcador — o padrão de antes, byte a byte.
 *
 * Também mede a condição "não muda cores": o layout só mexe em disposição, e a
 * grade não ganha cor, fundo nem `<style>`.
 */

const get = vi.hoisted(() => vi.fn());

const ORG = "00000000-0000-4000-8000-0000000005aa";
const CONTATO = "c0000000-0000-4000-8000-000000000001";
const CONVERSA = "cv-1";

const conversa = {
  id: CONVERSA,
  organization_id: ORG,
  contact_id: CONTATO,
  channel_session_id: "cs-1",
  status: "open",
  tags: [],
  assigned_to_user_id: null,
  bot_silenced_until: null,
  service_revision: 1,
  current_demanda_id: null,
  last_inbound_at: "2026-09-15T12:00:00Z",
  unread_count_for_assignee: 0,
  channel_sessions: { provider: "waha" },
  contacts: {
    id: CONTATO,
    display_name: "Fulana",
    name: null,
    phone_number: "5511999",
    tags: [],
    is_anonymized: false,
  },
};

const resumo = {
  data: {
    leads: [],
    orders: [],
    activities: [],
    demandas: [],
    fatos: [],
    historico: [],
  },
};

get.mockImplementation(async (url?: string) => {
  const bruto = url ?? "";
  if (bruto === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  if (bruto.includes("crm-summary")) return resumo;
  return { data: [] };
});

vi.mock("@/components/pagamentos/CobrancasDoCliente", () => ({ CobrancasDoCliente: () => null }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => get(...args),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));
vi.mock("@/hooks/inbox/useConversationsRealtime", () => ({
  useConversationsRealtime: () => ({
    data: { pages: [{ data: [conversa] }] },
    realtimeStatus: "ok",
    seguranca: { divergencias: 0 },
  }),
  // O bloco CONTATOS da busca (#6569): sem busca na tela, não há bloco.
  useContatosDaBusca: () => ({ data: undefined, isPending: false, hasNextPage: false }),
}));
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
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "u-1", role: "admin", support: null, is_platform_admin: false },
    activeOrg: { orgId: ORG, name: "Org", role: "admin" },
  }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/inbox/ConversationList", () => ({ ConversationList: () => null }));
vi.mock("@/components/inbox/InboxFilters", () => ({ InboxFilters: () => null }));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/inbox/ConversationHeader", () => ({ ConversationHeader: () => null }));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({ InboxKeyboardShortcuts: () => null }));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));
vi.mock("@/components/inbox/NumeroForaDoAr", () => ({ NumeroForaDoAr: () => null }));
vi.mock("@/components/inbox/PainelIniciarConversa", () => ({ BotaoIniciarConversa: () => null }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false, isLoading: false }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";
import type { LayoutDeExtensao } from "@/lib/extensions/layout";

beforeAll(() => {
  Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true });
  Element.prototype.getBoundingClientRect = function (): DOMRect {
    return {
      width: 1040,
      left: 0,
      right: 1040,
      top: 0,
      bottom: 800,
      x: 0,
      y: 0,
      height: 800,
      toJSON: () => ({}),
    } as DOMRect;
  };
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});

function montar(layoutDeExtensao: LayoutDeExtensao | null, painelRecolhidoInicial?: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <InboxLayout
        initialSelectedId={CONVERSA}
        layoutDeExtensao={layoutDeExtensao}
        painelRecolhidoInicial={painelRecolhidoInicial}
      />
    </QueryClientProvider>,
  );
}

function grade(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-realtime-status]");
  if (!el) throw new Error("a grade do Inbox não renderizou");
  return el;
}

const trilhaDaFicha = "xl:grid-cols-[272px_1fr_296px]";
const trilhaDoTrilho = "xl:grid-cols-[272px_1fr_2.75rem]";

describe("Inbox em trilho — layout de extensão aplicado na tela (#5977)", () => {
  it("aplicado: a ficha nasce no trilho e a grade carrega o marcador", async () => {
    montar("inbox-em-trilho");
    expect(await screen.findByTestId("inbox-painel-recolhido")).toBeTruthy();
    expect(screen.queryByTestId("inbox-demandas")).toBeNull();
    expect(grade().className).toContain(trilhaDoTrilho);
    expect(grade().className).not.toContain(trilhaDaFicha);
    expect(grade().getAttribute("data-layout-de-extensao")).toBe("inbox-em-trilho");
  });

  it("sem layout (removido): volta ao padrão, com a ficha aberta e sem marcador", async () => {
    montar(null);
    expect(await screen.findByTestId("inbox-demandas")).toBeTruthy();
    expect(screen.queryByTestId("inbox-painel-recolhido")).toBeNull();
    expect(grade().className).toContain(trilhaDaFicha);
    expect(grade().className).not.toContain(trilhaDoTrilho);
    expect(grade().hasAttribute("data-layout-de-extensao")).toBe(false);
  });

  // A escolha da PESSOA vence a da empresa (doc 535, opção A). O cookie
  // `inbox_painel_recolhido` vale "0" depois que ela abre a ficha pelo botão; a
  // página passa isso como `false`, e o layout não pode fechar a ficha de novo.
  it("quem abriu a ficha pelo botão a encontra aberta, mesmo com o layout ligado", async () => {
    montar("inbox-em-trilho", false);
    expect(await screen.findByTestId("inbox-demandas")).toBeTruthy();
    expect(screen.queryByTestId("inbox-painel-recolhido")).toBeNull();
    expect(grade().className).toContain(trilhaDaFicha);
    // A disposição da empresa segue em vigor; só não passa por cima da pessoa.
    expect(grade().getAttribute("data-layout-de-extensao")).toBe("inbox-em-trilho");
  });

  it("não muda cores: a grade não ganha cor, fundo nem folha de estilo", async () => {
    montar("inbox-em-trilho");
    await screen.findByTestId("inbox-painel-recolhido");
    expect(grade().getAttribute("style") ?? "").not.toMatch(/color|background|--color-/i);
    expect(grade().style.backgroundColor).toBe("");
    expect(grade().style.color).toBe("");
    expect(document.querySelector("style[data-layout-de-extensao]")).toBeNull();
  });
});
