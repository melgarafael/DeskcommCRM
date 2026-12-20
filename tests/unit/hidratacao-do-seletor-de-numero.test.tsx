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
 * Componente de produção, consultas dublês, `renderToString` e `hydrateRoot` de
 * verdade — o mesmo molde de `hidratacao-do-badge-das-abas.test.tsx`.
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Os números que "chegam" do servidor de dados. `undefined` = ainda não chegaram. */
let canais: Array<{ id: string; display_name: string }> | undefined;

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais }),
  channelLabel: (c: { display_name: string }) => c.display_name,
}));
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

beforeEach(() => {
  canais = undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Inbox › o seletor de número hidrata sem divergir da lista de números", () => {
  it("controle: o HTML do servidor sai SEM o seletor (não há números no servidor)", () => {
    canais = TRES_NUMEROS;
    const html = renderToString(<InboxFilters value={FILTRO} onChange={() => {}} />);
    expect(html).toContain("Fila");
    expect(html, "o servidor passou a imprimir o seletor: a divergência volta").not.toContain(
      "Filtrar por número de WhatsApp",
    );
  });

  it("os números chegam ANTES da hidratação: nenhum erro recuperável, e o seletor aparece depois", async () => {
    const html = renderToString(<InboxFilters value={FILTRO} onChange={() => {}} />);
    // A consulta do shell resolve entre o HTML e a hidratação do Inbox — a janela do #418.
    canais = TRES_NUMEROS;

    const erros: unknown[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);

    await act(async () => {
      hydrateRoot(container, <InboxFilters value={FILTRO} onChange={() => {}} />, {
        onRecoverableError: (erro) => erros.push(erro),
      });
    });

    expect(erros, "o React teve de recuperar a árvore: o seletor divergiu do HTML").toEqual([]);
    expect(consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0])))).toEqual([]);

    // E o seletor NÃO sumiu para sempre: depois de montar, ele está lá.
    expect(container.querySelectorAll(SELETOR).length).toBe(1);
  });
});
