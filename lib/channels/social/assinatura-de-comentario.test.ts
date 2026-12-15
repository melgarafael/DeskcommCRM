/**
 * A assinatura do canal social recebe o COMENTÁRIO de post (issue #6283).
 *
 * ## O defeito
 *
 * A automação de comentário (#4075, e a resposta privada do #6281) só dispara
 * se o provedor entregar `comment.received`. A assinatura nascia só com
 * `message.*`, e a assinatura já existente era reaproveitada com essa lista —
 * então numa conta real o comentário nunca chegava.
 *
 * ## O que este arquivo prova
 *
 * 1. Conexão nova: a assinatura nasce com `comment.received`, e o canal guarda
 *    a lista com que ela nasceu.
 * 2. Conexão que acha uma assinatura antiga pela URL: troca por uma nova com a
 *    lista atual, criando ANTES de apagar a velha.
 * 3. Ressincronizar um canal anterior ao conserto (sem a lista gravada): troca a
 *    assinatura sem reconectar — mesmo caminho e segredo, id novo gravado, a
 *    velha apagada depois.
 * 4. Se o CRM não consegue gravar o id novo, a nova é apagada e a velha fica:
 *    nenhum id gravado aponta para uma assinatura que não existe.
 *
 * O provedor é DUBLADO — nada de rede de verdade nesta suíte.
 */
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: async (_db: unknown, v: string) => (v === "enc-segredo" ? "segredo-salvo" : "provider-key"),
  encryptWebhookSecret: async () => "enc",
}));
vi.mock("@/lib/channels/health", () => ({ resolverSaudeDaConexaoRemovida: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://zernio.test" }));

import { connectSocialInbox, EVENTOS_DO_WEBHOOK_SOCIAL, ressincronizarAssinaturaSocial } from "./store";

const ORG = "org-1";
const CONTA = "a".repeat(24);
const TOKEN = "b".repeat(48);
const ORIGEM = "https://crm.exemplo.com";
const URL_DO_CANAL = `${ORIGEM}/api/v1/webhooks/channel/${TOKEN}`;
const LISTA_ANTIGA = ["message.received", "message.sent", "message.delivered", "message.read", "message.failed"];

type Update = { patch: Record<string, unknown> };
function fakeDb(canais: Record<string, unknown>[], { falhaNaGravacao = false } = {}) {
  const updates: Update[] = [];
  const db = {
    from(tabela: string) {
      let patch: Record<string, unknown> | null = null;
      let campos = "";
      const q = {
        select: (c?: string) => ((campos = c ?? ""), q),
        update: (p: Record<string, unknown>) => ((patch = p), q),
        insert: () => q,
        eq: () => q,
        is: () => q,
        single: async () =>
          campos.startsWith("webhook_path_token")
            ? { data: { webhook_path_token: TOKEN, webhook_secret_encrypted: "enc-segredo" }, error: null }
            : { data: { id: "ch-1" }, error: null },
        maybeSingle: async () => {
          if (patch) return { data: { id: "ch-1" }, error: null }; // a trava do connect
          if (tabela === "channel_integrations")
            return { data: { profile_id: "p", credential_encrypted: "x" }, error: null };
          if (campos.startsWith("webhook_path_token"))
            return { data: { webhook_path_token: TOKEN, webhook_secret_encrypted: "enc-segredo" }, error: null };
          if (campos === "metadata") return { data: { metadata: canais[0]?.metadata }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (r: unknown) => void) => {
          if (patch) {
            updates.push({ patch });
            resolve({ data: null, error: falhaNaGravacao ? { message: "x" } : null });
            return;
          }
          resolve({ data: tabela === "channel_sessions" ? canais : null, error: null });
        },
      };
      return q;
    },
  };
  return { db: db as never, updates };
}

type Assinatura = { _id: string; url: string; isActive: boolean };
function provedor(assinaturas: Assinatura[]) {
  const ordem: string[] = [];
  h.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    const key = `${init.method} ${String(url).replace("https://zernio.test/v1/", "")}`;
    ordem.push(key);
    if (key.startsWith("GET accounts"))
      return new Response(
        JSON.stringify({
          accounts: [{ _id: CONTA, platform: "instagram", username: "loja", isActive: true, profileId: "p" }],
        }),
      );
    if (key === "GET webhooks/settings") return new Response(JSON.stringify({ webhooks: assinaturas }));
    if (key === "POST webhooks/settings") return new Response(JSON.stringify({ webhook: { _id: "wh-novo" } }));
    return new Response("{}", { status: 200 });
  });
  return ordem;
}

const criadas = () =>
  h.fetch.mock.calls
    .filter(([, init]) => (init as RequestInit).method === "POST")
    .map(([, init]) => JSON.parse((init as RequestInit).body as string) as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", h.fetch);
});

it("a lista de eventos inclui o comentário de post", () => {
  expect(EVENTOS_DO_WEBHOOK_SOCIAL).toContain("comment.received");
});

it("conexão nova: a assinatura nasce com comment.received e o canal guarda a lista", async () => {
  provedor([]);
  const { db, updates } = fakeDb([]);

  await connectSocialInbox(db, ORG, CONTA, ORIGEM);

  expect(criadas()).toHaveLength(1);
  expect(criadas()[0]?.events).toContain("comment.received");
  const final = updates.at(-1)?.patch;
  expect(final?.status).toBe("WORKING");
  expect(final?.metadata).toMatchObject({
    social_webhook_id: "wh-novo",
    social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
  });
});

it("conexão que acha a assinatura antiga pela URL: troca por uma com o comentário, criando antes de apagar", async () => {
  const ordem = provedor([{ _id: "wh-velho", url: URL_DO_CANAL, isActive: true }]);
  const pendente = {
    id: "ch-1",
    zernio_account_id: CONTA,
    status: "FAILED",
    metadata: {},
    updated_at: "2026-01-01T00:00:00Z",
  };
  const { db } = fakeDb([pendente]);

  await connectSocialInbox(db, ORG, CONTA, ORIGEM);

  expect(criadas()).toHaveLength(1);
  expect(criadas()[0]).toMatchObject({ url: URL_DO_CANAL, events: expect.arrayContaining(["comment.received"]) });
  expect(ordem.indexOf("POST webhooks/settings")).toBeLessThan(
    ordem.indexOf("DELETE webhooks/settings?webhookId=wh-velho"),
  );
});

const canalAnterior = {
  id: "ch-1",
  zernio_account_id: CONTA,
  display_name: "Instagram · loja",
  status: "WORKING",
  metadata: { social_webhook_id: "wh-velho", social_platform: "instagram", disabled: true },
  updated_at: "2026-01-01T00:00:00Z",
};

it("ressincronizar canal anterior ao conserto: troca a assinatura sem reconectar", async () => {
  const ordem = provedor([{ _id: "wh-velho", url: URL_DO_CANAL, isActive: true }]);
  const { db, updates } = fakeDb([canalAnterior]);

  const resultado = await ressincronizarAssinaturaSocial(db, ORG, CONTA, ORIGEM);

  expect(resultado).toEqual({ channel_id: "ch-1", resynced: true });
  expect(criadas()[0]?.events).toContain("comment.received");
  // Mesmo caminho e o segredo que o canal já tem: a rota de entrada segue aceitando.
  expect(criadas()).toEqual([
    {
      name: `CRM instagram ${CONTA.slice(-8)}`,
      url: URL_DO_CANAL,
      secret: "segredo-salvo",
      events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
      isActive: true,
    },
  ]);
  // Só o id e a lista mudam; o resto do metadata (aqui, a pausa) fica.
  expect(updates).toEqual([
    {
      patch: {
        metadata: {
          ...canalAnterior.metadata,
          social_webhook_id: "wh-novo",
          social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
        },
      },
    },
  ]);
  const apagar = ordem.indexOf("DELETE webhooks/settings?webhookId=wh-velho");
  expect(apagar).toBeGreaterThan(ordem.indexOf("POST webhooks/settings"));
});

it("ressincronizar canal que já tem a lista atual: nada é recriado", async () => {
  provedor([{ _id: "wh-1", url: URL_DO_CANAL, isActive: true }]);
  const { db, updates } = fakeDb([
    { ...canalAnterior, metadata: { social_webhook_id: "wh-1", social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL] } },
  ]);

  const resultado = await ressincronizarAssinaturaSocial(db, ORG, CONTA, ORIGEM);

  expect(resultado).toEqual({ channel_id: "ch-1", resynced: false });
  expect(criadas()).toEqual([]);
  expect(updates).toEqual([]);
});

it("canal com a lista ANTIGA gravada também é trocado", async () => {
  provedor([{ _id: "wh-velho", url: URL_DO_CANAL, isActive: true }]);
  const { db } = fakeDb([{ ...canalAnterior, metadata: { ...canalAnterior.metadata, social_webhook_events: LISTA_ANTIGA } }]);

  await ressincronizarAssinaturaSocial(db, ORG, CONTA, ORIGEM);

  expect(criadas()).toHaveLength(1);
});

it("id novo não gravado: apaga a nova, mantém a velha e diz que não confirmou", async () => {
  const ordem = provedor([{ _id: "wh-velho", url: URL_DO_CANAL, isActive: true }]);
  const { db } = fakeDb([canalAnterior], { falhaNaGravacao: true });

  await expect(ressincronizarAssinaturaSocial(db, ORG, CONTA, ORIGEM)).rejects.toThrow(
    "Webhook criado; não foi possível confirmar o estado no CRM.",
  );
  expect(ordem).toContain("DELETE webhooks/settings?webhookId=wh-novo");
  expect(ordem).not.toContain("DELETE webhooks/settings?webhookId=wh-velho");
});
