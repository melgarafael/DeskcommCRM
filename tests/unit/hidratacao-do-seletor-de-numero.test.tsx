/**
 * O SELETOR DE NÚMERO DO INBOX NÃO DIVERGE NA HIDRATAÇÃO.
 *
 * Medido na bancada de produção (55 cargas de `/app/inbox?id=` numa organização
 * com 3 números, 5 com `Minified React error #418`): o HTML do servidor saía sem
 * o "Filtrar por número de WhatsApp" e o DOM recuperado pelo cliente o trazia
 * antes de "Filtrar por tag" — a única diferença entre os dois. A lista de
 * números vem de `useChannelSessions` (react-query), que o shell já busca antes
 * de o Inbox hidratar; quando a resposta chegava primeiro, o seletor nascia no
 * render da hidratação. É o #3736 (badge das abas) por outra consulta.
 *
 * Componente de produção e `useChannelSessions` DE VERDADE: a marca saiu do
 * Inbox e mora no hook (`useConsultaDepoisDeMontar`), então só o transporte é
 * dublê e o cache do react-query chega cheio na hidratação. `renderToString` e
 * `hydrateRoot` de verdade.
 */
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hidratarComCacheCheio } from "@/tests/helpers/hidratar-com-cache";

// O transporte de `useChannelSessions`: nenhuma busca sai do teste.
vi.mock("@/hooks/inbox/useMinhasNaoLidas", () => ({
  useMinhasNaoLidas: () => ({ data: 0 }),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: () => new Promise(() => {}) } }));
vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: null }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    activeOrg: { orgId: "org-1", role: "manager", visibility_mode: "all" },
  }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/components/inbox/SeletorDeAtendente", () => ({
  SeletorDeAtendente: () => null,
}));

import { InboxFilters } from "@/components/inbox/InboxFilters";

type PropsDoInbox = Parameters<typeof InboxFilters>[0];
const FILTRO = {
  tab: "all",
  search: "",
  assigned_to: null,
  onlyUnread: false,
  tags: [],
  tagMode: "any",
  channel_session_id: null,
} as unknown as PropsDoInbox["value"];
const TRES_NUMEROS = [
  { id: "c1", display_name: "Loja" },
  { id: "c2", display_name: "Suporte" },
  { id: "c3", display_name: "Vendas" },
];
const SELETOR = '[aria-label="Filtrar por número de WhatsApp"]';

let desmontar: (() => void) | undefined;
afterEach(() => {
  desmontar?.();
  desmontar = undefined;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** Os números que a casca já buscou — no cache do react-query. */
function comTresNumeros(cache: QueryClient) {
  cache.setQueryData(["channel-sessions"], { data: TRES_NUMEROS });
}

describe("Inbox › o seletor de número hidrata sem divergir da lista de números", () => {
  it("controle: o HTML do servidor sai SEM o seletor, mesmo com os números no cache", () => {
    const cache = new QueryClient();
    comTresNumeros(cache);
    const html = renderToString(
      <QueryClientProvider client={cache}>
        <InboxFilters value={FILTRO} onChange={() => {}} />
      </QueryClientProvider>,
    );
    expect(html).toContain("Fila");
    expect(html, "o servidor passou a imprimir o seletor: a divergência volta").not.toContain(
      "Filtrar por número de WhatsApp",
    );
  });

  it("os números chegam ANTES da hidratação: nenhum erro recuperável, e o seletor aparece depois", async () => {
    // A consulta do shell resolve entre o HTML e a hidratação do Inbox — a janela do #418.
    const r = await hidratarComCacheCheio(() => <InboxFilters value={FILTRO} onChange={() => {}} />, comTresNumeros);
    desmontar = r.desmontar;

    expect(r.erros, "o React teve de recuperar a árvore: o seletor divergiu do HTML").toEqual([]);

    // E o seletor NÃO sumiu para sempre: depois de montar, ele está lá.
    expect(r.container.querySelectorAll(SELETOR).length).toBe(1);
  });
});
