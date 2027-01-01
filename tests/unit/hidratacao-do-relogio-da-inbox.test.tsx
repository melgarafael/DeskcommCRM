/**
 * A PRIMEIRA RENDERIZAÇÃO DA INBOX NÃO DEPENDE DO RELÓGIO DO NAVEGADOR (#6512).
 *
 * ─── O defeito ───────────────────────────────────────────────────────────────
 *
 * `Minified React error #418` em toda carga de `/app/inbox` numa instalação
 * nova. A árvore da inbox tem relógios de tela que nasciam lendo o relógio de
 * QUEM RENDERIZA (`useState(() => new Date())`, `new Date()` no corpo do
 * render): no servidor é a hora do servidor; na hidratação é a hora do
 * navegador. Quando a distância muda de faixa — "Janela fechada há 1d" de um
 * lado, "há 3d" do outro; "11:50" de um lado, "2 dias" do outro — o React 19
 * compara HTML e primeiro render do cliente, não batem, e recupera a árvore
 * inteira (#418).
 *
 * ─── Por que o teste adianta o relógio ENTRE os dois lados ───────────────────
 *
 * `renderToString` de verdade + `hydrateRoot` de verdade, como nos irmãos
 * (`hidratacao-do-badge-das-abas.test.tsx`): o HTML sai no instante T1 (o
 * relógio do servidor); antes de hidratar o relógio global anda para T2 (o do
 * navegador do operador). O componente recebe `agora`/`agoraInicial` com o
 * instante T1 do servidor — é o que a página passa. Sem o conserto, o primeiro
 * render do cliente lê `new Date()` (= T2) e diverge; com o conserto, o
 * primeiro render usa T1 e só depois de montar o relógio passa a ser o do
 * cliente.
 *
 * ─── O que NÃO foi medido aqui ───────────────────────────────────────────────
 *
 * Nenhum `next build`/Chromium: a bancada desta fatia é de componente. O
 * `Minified React error #418` da página é reproduzido pelo MESMO caminho
 * (`renderToString` + `hydrateRoot` com relógios diferentes), não por um build
 * de produção.
 */
import { act, type ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));

import { ConversationListItem } from "@/components/inbox/ConversationListItem";
import { JanelaSelo } from "@/components/inbox/JanelaSelo";
import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";

/** O relógio do servidor quando o HTML foi pintado. */
const T1 = new Date("2026-12-17T15:00:00.000Z");
/** O relógio do navegador de quem abriu a página — dois dias depois. */
const T2 = new Date("2026-12-19T15:00:00.000Z");

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Renderiza no "servidor" (T1), adianta o relógio para T2 e hidrata. */
async function hidratar<Elemento extends ReactElement>(
  elemento: Elemento,
  servidor: Elemento,
): Promise<{ container: HTMLElement; erros: unknown[]; htmlDoServidor: string }> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T1);
  const htmlDoServidor = renderToString(servidor);

  vi.setSystemTime(T2);
  const erros: unknown[] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  container.innerHTML = htmlDoServidor;
  document.body.appendChild(container);

  await act(async () => {
    hydrateRoot(container, elemento, {
      onRecoverableError: (erro) => erros.push(erro),
    });
  });

  return { container, erros, htmlDoServidor };
}

const conversa = {
  id: "c1",
  organization_id: "org",
  contact_id: "ct1",
  channel_session_id: "s1",
  channel: "whatsapp",
  status: "open",
  last_message_at: "2026-12-17T14:50:00.000Z",
  last_inbound_at: "2026-12-17T14:50:00.000Z",
  awaiting_since: "2026-12-17T14:50:00.000Z",
  last_message_preview: "olá",
  unread_count_for_assignee: 1,
  created_at: "2026-12-17T13:00:00.000Z",
  channel_sessions: { provider: "zernio" },
  contacts: {
    id: "ct1",
    display_name: "Cliente",
    name: null,
    phone_number: "+595999",
    tags: [],
    is_blocked: false,
    is_anonymized: false,
  },
} as unknown as ConversationWithContact;

describe("Inbox › o relógio da tela não decide o primeiro render (#6512)", () => {
  it("ConversationListItem: 'Aguardando há…' e a hora do canto usam o instante do servidor na hidratação", async () => {
    const pintar = (agora: Date) => (
      <ConversationListItem
        conversation={conversa}
        isSelected={false}
        onSelect={() => {}}
        queuePosition={3}
        agora={agora}
      />
    );

    // O mesmo instante do servidor (T1) dos dois lados: o relógio do cliente
    // (T2, dois dias depois) só pode entrar DEPOIS de montar.
    const { erros } = await hidratar(pintar(T1), pintar(T1));

    expect(erros, "o primeiro render do cliente divergiu do HTML do servidor").toEqual([]);
  });

  it("JanelaSelo: 'Janela fechada há…' não é recalculado com o relógio do navegador antes de hidratar", async () => {
    const pintar = (agora: Date) => (
      <JanelaSelo
        provider="zernio"
        lastInboundAt="2026-12-16T14:00:00.000Z"
        agora={agora}
      />
    );

    const { erros } = await hidratar(pintar(T1), pintar(T1));

    expect(erros, "o selo da janela divergiu do HTML do servidor").toEqual([]);
  });
});
