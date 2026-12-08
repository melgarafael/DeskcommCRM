import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Conexão de SMS arquivada (#4415): o fornecedor ainda pode chamar a URL de
 * recebimento, porque a soltura do número ao desconectar é melhor esforço. Ele
 * lê a resposta como instrução, e JSON ali vira um aviso por mensagem. A rota
 * ignora o evento, como para qualquer canal arquivado, mas responde no formato
 * do canal. Os outros canais arquivados continuam recebendo o JSON de antes.
 */

const sessao = vi.hoisted(() => ({ provider: "" }));
const escritas = vi.hoisted(() => ({ total: 0 }));

function cadeia(op: string): Record<string, unknown> {
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({
            data: {
              id: "sessao-1",
              organization_id: "org-1",
              provider: sessao.provider,
              display_name: "SMS +15555550123",
              phone_number: "+15555550123",
              webhook_secret_encrypted: "\\xab",
              archived_at: "2026-12-01T00:00:00Z",
            },
            error: null,
          });
        }
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        if (op !== "select") escritas.total += 1;
        return () => proxy;
      },
    },
  );
  return proxy;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => {
      escritas.total += 1;
      return { data: null, error: null };
    },
    from: () => ({
      select: () => cadeia("select"),
      insert: () => cadeia("insert"),
      update: () => cadeia("update"),
      upsert: () => cadeia("upsert"),
      delete: () => cadeia("delete"),
    }),
  }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: async () => "segredo" }));

import { POST } from "@/app/api/v1/webhooks/channel/[token]/route";
import { CHANNEL_PROVIDER_TWILIO, CHANNEL_PROVIDER_WAHA } from "@/lib/channels/capabilities";

async function chamar() {
  const req = new Request("http://x/api/v1/webhooks/channel/token-de-teste", {
    method: "POST",
    body: "From=%2B14155550100&To=%2B15555550123&Body=oi",
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });
  return POST(req as never, { params: Promise.resolve({ token: "token-de-teste" }) } as never);
}

beforeEach(() => {
  escritas.total = 0;
});

describe("conexão arquivada", () => {
  it("de SMS: responde no formato que o fornecedor lê, e nada é ingerido", async () => {
    sessao.provider = CHANNEL_PROVIDER_TWILIO;
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("xml");
    expect(await res.text()).toContain("<Response");
    expect(escritas.total).toBe(0);
  });

  it("controle: de outro canal, segue o JSON de ignorado", async () => {
    sessao.provider = CHANNEL_PROVIDER_WAHA;
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { status: "ignored", reason: "canal_arquivado" } });
  });
});
