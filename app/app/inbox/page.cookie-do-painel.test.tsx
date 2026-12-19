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

const h = vi.hoisted(() => ({ cookie: undefined as string | undefined }));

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
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/inbox/rascunho-sugerido", () => ({ lerRascunho: async () => null }));
vi.mock("@/app/actions/inbox/modulosDaLateral", () => ({
  carregarModulosDaLateral: async () => ({ modulos: [] }),
}));
vi.mock("@/app/actions/inbox/abasDaInbox", () => ({
  carregarAbasDaInbox: async () => ({ abas: [] }),
}));
vi.mock("@/app/actions/inbox/vistaDaPessoa", () => ({
  carregarVistaDoInbox: async () => ({ vista: "completa", empresa: "completa" }),
}));
vi.mock("@/lib/extensions/layout-da-organizacao", () => ({
  lerLayoutDaExtensaoDaOrganizacao: async () => "inbox-em-trilho",
}));

import InboxPage from "@/app/app/inbox/page";

async function propsDaInbox() {
  const el = (await InboxPage({ searchParams: Promise.resolve({}) })) as ReactElement<{
    painelRecolhidoInicial?: boolean;
    layoutDeExtensao?: string | null;
  }>;
  return el.props;
}

beforeEach(() => {
  h.cookie = undefined;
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
