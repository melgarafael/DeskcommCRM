// @vitest-environment node
/**
 * O COOKIE DO PAINEL DO CONTATO É LIDO EM TRÊS ESTADOS (#5977, doc 535 A).
 *
 * `inbox_painel_recolhido` vale "1" (a pessoa recolheu), "0" (abriu) ou não
 * existe (nunca mexeu no botão). Só o ausente pode chegar à Inbox como
 * `undefined` — é o único caso em que a disposição da extensão decide. Se a
 * página voltar a ler só `=== "1"`, o "0" e o ausente viram `false` e o layout
 * da empresa perde a vez de quem nunca escolheu; este teste reprova essa volta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const h = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  /** `organizations.settings` da org ativa (#6541: a assinatura dos atendentes). */
  settings: {} as Record<string, unknown>,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (nome: string) =>
      nome === "inbox_painel_recolhido" && h.cookie !== undefined ? { value: h.cookie } : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: "user-1", idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org-1", role: "agent" }),
}));
vi.mock("@/components/inbox/InboxLayout", () => ({ InboxLayout: () => null }));
vi.mock("@/components/shell/AvisoSemOrganizacao", () => ({ AvisoSemOrganizacao: () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { settings: h.settings }, error: null }) }),
      }),
    }),
  }),
}));
vi.mock("@/lib/inbox/rascunho-sugerido", () => ({ lerRascunho: async () => null }));
vi.mock("@/app/actions/inbox/modulosDaLateral", () => ({
  carregarModulosDaLateral: async () => ({ modulos: [] }),
}));
vi.mock("@/app/actions/inbox/abasDaInbox", () => ({
  carregarAbasDaInbox: async () => ({ abas: [] }),
}));
vi.mock("@/lib/extensions/layout-da-organizacao", () => ({
  lerLayoutDaExtensaoDaOrganizacao: async () => "inbox-em-trilho",
}));

import InboxPage from "@/app/app/inbox/page";

async function propsDaInbox() {
  const el = (await InboxPage({ searchParams: Promise.resolve({}) })) as ReactElement<{
    painelRecolhidoInicial?: boolean;
    layoutDeExtensao?: string | null;
    assinaHumanos?: boolean;
    agoraInicial?: string;
  }>;
  return el.props;
}

beforeEach(() => {
  h.cookie = undefined;
  h.settings = {};
  vi.useRealTimers();
});

describe("Inbox — o cookie do painel do contato em três estados", () => {
  it("ausente (nunca escolheu) chega como undefined, e a disposição da extensão decide", async () => {
    const p = await propsDaInbox();
    expect(p.painelRecolhidoInicial).toBeUndefined();
    expect(p.layoutDeExtensao).toBe("inbox-em-trilho");
  });

  it('"0" (abriu pelo botão) chega como false — a escolha da pessoa vence o layout', async () => {
    h.cookie = "0";
    expect((await propsDaInbox()).painelRecolhidoInicial).toBe(false);
  });

  it('"1" (recolheu pelo botão) chega como true', async () => {
    h.cookie = "1";
    expect((await propsDaInbox()).painelRecolhidoInicial).toBe(true);
  });
});

// #6541: o menu «Enviar sem assinatura» só aparece onde há assinatura a pular.
describe("Inbox — a assinatura dos atendentes chega ao compositor", () => {
  it("desligada (o padrão de fábrica): assinaHumanos = false", async () => {
    expect((await propsDaInbox()).assinaHumanos).toBe(false);
  });

  it("ligada: assinaHumanos = true", async () => {
    h.settings = { assinatura_mensagens: { humanos: true, ia: false } };
    expect((await propsDaInbox()).assinaHumanos).toBe(true);
  });
});

// #6512: o primeiro render da Inbox usa o instante em que o SERVIDOR pintou a
// página, e só esta página o entrega. Sem a prop, `useAgoraDaTela` cai no
// relógio de quem renderiza e o React #418 volta — com todos os testes de
// componente verdes, porque eles passam o `agora` à mão.
describe("Inbox — o instante do servidor chega ao primeiro render", () => {
  it("agoraInicial = o relógio do servidor no momento da resposta", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-17T15:00:00.000Z"));
    expect((await propsDaInbox()).agoraInicial).toBe("2026-12-17T15:00:00.000Z");
  });
});
