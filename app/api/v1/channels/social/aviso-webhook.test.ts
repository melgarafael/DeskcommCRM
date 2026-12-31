/**
 * O GET de Conexões → Redes sociais precisa DIZER que o webhook do canal está
 * no domínio antigo (#2863).
 *
 * A ação de ressincronizar já existe (#2867); o que faltava era a tela parar de
 * dizer `WORKING` quando a assinatura registrada aponta para outro host. Aqui a
 * store é dublada de propósito: o cálculo do estado tem suíte própria
 * (`lib/channels/social/estado-do-webhook.test.ts`), e este arquivo prova só o
 * que a ROTA entrega — o `status_efetivo`, as duas origens e o motivo.
 */
import type * as SocialClient from "@/lib/channels/social/client";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://crm.novo.com";
  return {
    role: vi.fn(),
    read: vi.fn(),
    channels: vi.fn(),
    accounts: vi.fn(),
    estados: vi.fn(),
  };
});
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/channels/social/store", () => ({
  readSocialIntegration: h.read,
  configureSocialIntegration: vi.fn(),
  desvincularPerfilSocial: vi.fn(),
  socialChannels: h.channels,
  connectSocialInbox: vi.fn(),
  disconnectSocialAccount: vi.fn(),
  ressincronizarAssinaturaSocial: vi.fn(),
  estadoDosWebhooksSociais: h.estados,
}));
vi.mock("@/lib/channels/social/client", async (original) => ({
  ...(await original<typeof SocialClient>()),
  listSocialAccounts: h.accounts,
}));
vi.mock("@/lib/channels/social/estado-do-webhook", () => ({
  estadoDosWebhooksSociais: h.estados,
}));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  h.role.mockResolvedValue({ ok: true, org: { orgId: "trusted" }, user: { id: "admin" } });
  h.read.mockResolvedValue({ key: "hidden-key", profileId: "profile" });
  h.channels.mockResolvedValue([
    {
      id: "ch-1",
      updated_at: "2026-10-06T00:00:00Z",
      accountId: "account",
      display_name: "Instagram · brand",
      status: "WORKING",
      metadata: {},
    },
  ]);
  h.accounts.mockResolvedValue([
    { _id: "account", platform: "instagram", username: "brand", isActive: true },
  ]);
  h.estados.mockResolvedValue(new Map());
});

it("entrega o estado do webhook e o status EFETIVO, mantendo `status` cru para as ações", async () => {
  h.estados.mockResolvedValue(
    new Map([
      [
        "ch-1",
        {
          status: "webhook_desalinhado",
          motivo: "origem_diferente",
          origem_registrada: "https://crm.antigo.com",
          origem_atual: "https://crm.novo.com",
          pode_ressincronizar: true,
        },
      ],
    ]),
  );

  const body = (await (await GET()).json()) as {
    data: { accounts: { channel: Record<string, unknown> }[] };
  };
  const canal = body.data.accounts[0]?.channel;

  // A coluna do banco continua WORKING (é ela que deixa o envio sair); o que a
  // tela lê é `status_efetivo`, e ele não diz WORKING.
  expect(canal?.status).toBe("WORKING");
  expect(canal?.status_efetivo).toBe("WEBHOOK_DESALINHADO");
  expect(canal?.webhook).toEqual({
    status: "webhook_desalinhado",
    motivo: "origem_diferente",
    origem_registrada: "https://crm.antigo.com",
    origem_atual: "https://crm.novo.com",
    pode_ressincronizar: true,
  });
  expect(h.estados).toHaveBeenCalledWith({}, "trusted", "https://crm.novo.com");
});

it("sem estado medido, o canal continua como antes — nada de inventar aviso", async () => {
  const body = (await (await GET()).json()) as {
    data: { accounts: { channel: Record<string, unknown> }[] };
  };
  const canal = body.data.accounts[0]?.channel;

  expect(canal?.status_efetivo).toBe("WORKING");
  expect(canal?.webhook).toBeNull();
});

it("não vaza token nem chave do provedor na resposta", async () => {
  h.estados.mockResolvedValue(
    new Map([
      [
        "ch-1",
        {
          status: "webhook_desalinhado",
          motivo: "origem_diferente",
          origem_registrada: "https://crm.antigo.com",
          origem_atual: "https://crm.novo.com",
          pode_ressincronizar: true,
        },
      ],
    ]),
  );

  const texto = JSON.stringify(await (await GET()).json());
  expect(texto).not.toContain("hidden-key");
  expect(texto).not.toContain("/api/v1/webhooks/channel/");
});
