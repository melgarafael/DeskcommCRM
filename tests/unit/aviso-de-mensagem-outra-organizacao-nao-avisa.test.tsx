/**
 * O AVISO DE MENSAGEM NOVA NÃO PERGUNTA POR CONVERSA DE OUTRA ORGANIZAÇÃO.
 *
 * O canal do navegador (`hooks/notifications/useInboundMessageAlerts.ts`)
 * assina `messages` filtrando por `organization_id`, mas o filtro é do lado do
 * servidor e a troca de organização (`useActiveOrg`) re-assina o canal. Uma
 * linha da organização ANTERIOR que ainda estava no ar na troca alcança o
 * `onChange` do hook: ele perguntava a `/aviso-de-mensagem` com o id da conversa
 * da outra organização, a rota responde 404 (quem não enxerga a conversa recebe
 * 404) e o Chromium ecoa o 404 como `console.error`, reprovando o aceite do e2e.
 *
 * As propriedades cobradas aqui são:
 *   1. Linha com `organization_id` de OUTRA organização não faz pedido nenhum
 *      (nem a rota de veredito) e não avisa.
 *   2. Linha da própria organização continua avisando normalmente (controle).
 *   3. O callback estável lê a organização ATIVA depois da troca: guardada a
 *      função do primeiro render, linha da organização antiga é ignorada e
 *      linha da organização nova é consultada e avisada.
 *
 * Roda com: npx vitest run tests/unit/aviso-de-mensagem-outra-organizacao-nao-avisa.test.tsx
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { toastFalso, fromDoBrowser, fetchFalso, orgAtiva } = vi.hoisted(() => ({
  toastFalso: vi.fn(),
  fromDoBrowser: vi.fn(),
  fetchFalso: vi.fn(),
  orgAtiva: { atual: "org-1" },
}));

/** O canal é de fora: aqui só interessa a função em que ele entrega o payload. */
const canal = vi.hoisted(() => ({ onChange: null as ((p: unknown) => void) | null }));

vi.mock("sonner", () => ({ toast: toastFalso }));
vi.mock("@/lib/notifications/emit", () => ({ emitNotification: vi.fn() }));
vi.mock("@/lib/notifications/push_client", () => ({ syncPushSubscription: vi.fn() }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => ({ orgId: orgAtiva.atual }) }));
vi.mock("@/hooks/notifications/OpenConversationContext", () => ({
  getOpenConversationId: () => null,
}));
vi.mock("@/hooks/realtime/useRealtimeChannel", () => ({
  useRealtimeChannel: (opts: { onChange: (p: unknown) => void }) => {
    canal.onChange = opts.onChange;
    return { status: "subscribed", ultimaEntrega: { current: null } };
  },
}));
vi.mock("@/lib/supabase/browser", () => ({
  createClient: () => ({
    from: (tabela: string) => {
      fromDoBrowser(tabela);
      const vazio = { data: null, error: null };
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: async () => vazio,
        single: async () => vazio,
        then: (resolver: (v: unknown) => unknown) => Promise.resolve(vazio).then(resolver),
      };
      return consulta;
    },
  }),
  prepareRealtimeAuthentication: vi.fn(),
}));

import { useInboundMessageAlerts } from "@/hooks/notifications/useInboundMessageAlerts";

function resposta(ok: boolean, corpo?: unknown) {
  return { ok, status: ok ? 200 : 404, url: "https://app.teste/api", json: async () => corpo };
}

function mensagem(organizationId: string, conversationId = "conv-1") {
  return {
    new: {
      id: `msg-${organizationId}-${conversationId}`,
      organization_id: organizationId,
      direction: "inbound",
      conversation_id: conversationId,
      contact_id: "ct-1",
      type: "text",
      body: "oi",
    },
  };
}

/** Veredito avisa; contato responde com nome; avatar sem foto. */
function servidorAvisa() {
  fetchFalso.mockImplementation(async (url: string) => {
    if (url.includes("/aviso-de-mensagem")) return resposta(true, { data: { avisar: true } });
    if (url.includes("/avatar")) return resposta(false);
    return resposta(true, { data: { display_name: "Maria Souza" } });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchFalso);
  canal.onChange = null;
  orgAtiva.atual = "org-1";
  servidorAvisa();
});

describe("aviso de mensagem nova — organização da linha", () => {
  it("linha de OUTRA organização não consulta a rota e não avisa", async () => {
    renderHook(() => useInboundMessageAlerts());
    await waitFor(() => expect(canal.onChange).not.toBeNull());

    canal.onChange!(mensagem("org-2"));
    await new Promise((r) => setTimeout(r, 80));

    expect(fetchFalso).not.toHaveBeenCalled();
    expect(toastFalso).not.toHaveBeenCalled();
  });

  it("controle: linha da própria organização continua consultando e avisando", async () => {
    renderHook(() => useInboundMessageAlerts());
    await waitFor(() => expect(canal.onChange).not.toBeNull());

    canal.onChange!(mensagem("org-1"));
    await waitFor(() =>
      expect(fetchFalso).toHaveBeenCalledWith("/api/v1/conversations/conv-1/aviso-de-mensagem", {
        credentials: "include",
      }),
    );
    await waitFor(() => expect(toastFalso).toHaveBeenCalled());
    expect(toastFalso.mock.calls.at(-1)![0]).toBe("Maria Souza");
  });

  it("o callback estável lê a organização ativa depois da troca", async () => {
    const { rerender } = renderHook(() => useInboundMessageAlerts());
    await waitFor(() => expect(canal.onChange).not.toBeNull());
    const callbackDoPrimeiroRender = canal.onChange!;

    orgAtiva.atual = "org-2";
    rerender();

    // Linha atrasada da organização que acabou de sair: ignorada.
    callbackDoPrimeiroRender(mensagem("org-1", "conv-antiga"));
    await new Promise((r) => setTimeout(r, 80));
    expect(fetchFalso).not.toHaveBeenCalled();
    expect(toastFalso).not.toHaveBeenCalled();

    // Linha da organização agora ativa: consultada e avisada.
    callbackDoPrimeiroRender(mensagem("org-2", "conv-nova"));
    await waitFor(() =>
      expect(fetchFalso).toHaveBeenCalledWith("/api/v1/conversations/conv-nova/aviso-de-mensagem", {
        credentials: "include",
      }),
    );
    await waitFor(() => expect(toastFalso).toHaveBeenCalled());
    expect(toastFalso.mock.calls.at(-1)![0]).toBe("Maria Souza");
  });
});
