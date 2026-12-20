// @vitest-environment node
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(),
  encryptWebhookSecret: vi.fn(),
}));

import type { EventRow } from "@/lib/event-log/dispatcher";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { verifyYampiHmac } from "@/lib/yampi/hmac";
import { POST as yampiWebhookPost } from "@/app/api/v1/webhooks/yampi/[token]/route";
import { evaluateConditions } from "@/lib/automation/conditions";
import {
  EVENTOS_YAMPI,
  processYampiEvent,
  YAMPI_ORDER_CONSUMER_KEY,
} from "@/workers/yampi-order-worker";
import { yampiOrderHandler } from "@/workers/yampi-order.handler";

type Row = Record<string, unknown>;

let integrations: Row[] = [];
let webhookLogs: Row[] = [];
let orders: Row[] = [];
let contacts: Row[] = [];
let emittedRpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
let eventLogInserts: Row[] = [];

function getColValue(row: Row, col: string): unknown {
  if (col === "source_metadata->>yampi_customer_id") {
    return (row.source_metadata as Record<string, unknown> | undefined)?.["yampi_customer_id"];
  }
  return row[col];
}

function makeFakeAdmin() {
  return {
    rpc: async (fn: string, params: Record<string, unknown>) => {
      // A marca de apagamento mora no banco; aqui ninguém foi apagado, e a
      // criação guardada pela marca grava o contato como o insert direto.
      if (fn === "fn_lgpd_titular_apagado_desde") return { data: false, error: null };
      if (fn === "fn_lgpd_criar_contato_fora_da_marca") {
        const id = `contacts-${contacts.length + 1}`;
        contacts.push({
          id,
          organization_id: params.p_org,
          name: params.p_nome,
          phone_number: params.p_telefone,
          email: params.p_email,
          source: params.p_source,
          source_metadata: params.p_source_metadata,
        });
        return { data: id, error: null };
      }
      if (fn === "fn_yampi_gravar_pedido") {
        const previo = orders.find(
          (o) => o.organization_id === params.p_org && o.external_provider === "yampi" && o.external_id === params.p_external_id,
        );
        const pessoal = params.p_pessoal !== null && previo?.is_anonymized !== true;
        const linha = {
          ...(params.p_operacional as Row),
          ...(pessoal ? { ...(params.p_pessoal as Row), contact_id: params.p_contato } : {}),
        };
        if (previo) Object.assign(previo, linha);
        else
          orders.push({
            id: `order-${orders.length + 1}`,
            organization_id: params.p_org,
            external_provider: "yampi",
            external_id: params.p_external_id,
            is_anonymized: false,
            ...linha,
          });
        return { data: { pessoal, previo: Boolean(previo) }, error: null };
      }
      emittedRpcCalls.push({ fn, params });
      return { data: "evt-rpc-1", error: null };
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const tableRows = (): Row[] => {
        if (table === "tenant_integrations") return integrations;
        if (table === "webhook_events_log") return webhookLogs;
        if (table === "orders") return orders;
        if (table === "contacts") return contacts;
        if (table === "event_log") return eventLogInserts;
        return [];
      };

      const listFilters: Array<(r: Row) => boolean> = [];
      let patch: Row | null = null;
      const filtradas = () =>
        tableRows().filter(
          (r) =>
            filters.every(([col, val]) => getColValue(r, col) === val) &&
            listFilters.every((f) => f(r)),
        );
      const q: Record<string, unknown> = {
        select: () => q,
        eq(col: string, val: unknown) {
          filters.push([col, val]);
          return q;
        },
        in(col: string, vals: unknown[]) {
          listFilters.push((r) => vals.includes(r[col]));
          return q;
        },
        is(col: string, val: unknown) {
          listFilters.push((r) => (r[col] ?? null) === val);
          return q;
        },
        limit: () => q,
        order: () => q,
        update(row: Row) {
          patch = row;
          return q;
        },
        then: (resolve: (v: { data: Row[]; error: null }) => void) => {
          const linhas = filtradas();
          if (patch) for (const linha of linhas) Object.assign(linha, patch);
          resolve({ data: linhas, error: null });
        },
        maybeSingle: async () => {
          const found = filtradas()[0] ?? null;
          return { data: found, error: null };
        },
        insert: (row: Row) => {
          // O que o Postgres recusa em `contacts` (medido na prova pela tela):
          // `email_normalized` é coluna GERADA e `phone_whatsapp` só aceita
          // sim/nao/nao_sei. O dublê recusa igual, senão o teste passa onde o
          // banco não deixa.
          const recusaDoBanco =
            table === "contacts" && "email_normalized" in row
              ? {
                  code: "428C9",
                  message: 'cannot insert a non-DEFAULT value into column "email_normalized"',
                }
              : table === "contacts" &&
                  row.phone_whatsapp !== undefined &&
                  !["sim", "nao", "nao_sei", null].includes(row.phone_whatsapp as string | null)
                ? {
                    code: "23514",
                    message: 'violates check constraint "contacts_phone_whatsapp_check"',
                  }
                : null;
          if (recusaDoBanco) {
            return {
              select: () => ({
                maybeSingle: async () => ({ data: null, error: recusaDoBanco }),
                single: async () => ({ data: null, error: recusaDoBanco }),
              }),
              then: (resolve: (v: { error: typeof recusaDoBanco }) => void) =>
                resolve({ error: recusaDoBanco }),
            };
          }
          if (table === "webhook_events_log") {
            const duplicate = webhookLogs.some(
              (r) =>
                r.provider === "yampi" &&
                r.organization_id === row.organization_id &&
                r.external_id === row.external_id,
            );
            if (duplicate) {
              const dupErr = {
                code: "23505",
                message: "duplicate key value violates unique constraint",
              };
              return {
                select: () => ({
                  maybeSingle: async () => ({ data: null, error: dupErr }),
                  single: async () => ({ data: null, error: dupErr }),
                }),
                then: (resolve: (v: { error: typeof dupErr }) => void) =>
                  resolve({ error: dupErr }),
              };
            }
          }
          const id = `${table}-${tableRows().length + 1}`;
          const saved = { id, ...(table === "orders" ? { is_anonymized: false } : {}), ...row };
          tableRows().push(saved);
          const result = {
            select: () => ({
              maybeSingle: async () => ({ data: saved, error: null }),
              single: async () => ({ data: saved, error: null }),
            }),
            then: (resolve: (v: { error: null }) => void) => resolve({ error: null }),
          };
          return result;
        },
        upsert: async (row: Row) => {
          const idx = orders.findIndex(
            (o) =>
              o.organization_id === row.organization_id &&
              o.external_provider === row.external_provider &&
              o.external_id === row.external_id,
          );
          if (idx >= 0) {
            orders[idx] = { ...orders[idx], ...row };
          } else {
            orders.push({ id: `order-${orders.length + 1}`, ...row });
          }
          return { error: null };
        },
      };
      return q;
    },
  };
}

function signYampi(rawBody: string, secret: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
}

function makeWebhookRequest(token: string, rawBody: string, sig?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (sig !== undefined) headers["x-yampi-hmac-sha256"] = sig;
  return new NextRequest(`https://crm.exemplo.com/api/v1/webhooks/yampi/${token}`, {
    method: "POST",
    headers,
    body: rawBody,
  });
}

function makeEventRow(eventType: string, payload: Record<string, unknown>): EventRow {
  return {
    id: `evt-${Math.random().toString(36).slice(2, 8)}`,
    organization_id: "org-1",
    event_type: eventType,
    entity_kind: "yampi_webhook",
    entity_id: null,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: new Date().toISOString(),
  };
}

/**
 * O aviso como o receptor o deixa: o corpo da Yampi no arquivo do webhook
 * (`webhook_events_log`, que a retenção esvazia) e, no evento, só o ponteiro.
 */
function avisoNoArquivo(
  eventType: string,
  corpo: Record<string, unknown> | null,
  org = "org-1",
): EventRow {
  const id = `wel-${webhookLogs.length + 1}`;
  webhookLogs.push({ id, organization_id: org, provider: "yampi", payload_parsed: corpo });
  return makeEventRow(eventType, { webhook_event_id: id });
}

describe("Conector nativo Yampi", () => {
  beforeEach(() => {
    integrations = [
      {
        id: "int-yampi-1",
        organization_id: "org-1",
        provider: "yampi",
        status: "healthy",
        webhook_path_token: "tok_yampi_1234567890abcdef",
        webhook_secret_encrypted: "\\xdeadbeef",
      },
    ];
    webhookLogs = [];
    orders = [];
    contacts = [];
    emittedRpcCalls = [];
    eventLogInserts = [];
    vi.mocked(createAdminClient).mockReturnValue(
      makeFakeAdmin() as unknown as ReturnType<typeof createAdminClient>,
    );
    vi.mocked(decryptWebhookSecret).mockResolvedValue("segredo_yampi_super_forte");
    vi.mocked(moduloLigado).mockResolvedValue(true);
  });

  it("verifyYampiHmac valida HMAC-SHA256 em Base64 e falha fechado", () => {
    const body = JSON.stringify({ event: "order.created", resource: { id: 10 } });
    const sig = signYampi(body, "segredo_yampi_super_forte");

    expect(verifyYampiHmac(body, sig, "segredo_yampi_super_forte")).toBe(true);
    expect(verifyYampiHmac(body + " ", sig, "segredo_yampi_super_forte")).toBe(false);
    expect(verifyYampiHmac(body, "assinatura-invalida", "segredo_yampi_super_forte")).toBe(false);
    expect(verifyYampiHmac(body, null, "segredo_yampi_super_forte")).toBe(false);
    expect(verifyYampiHmac(body, sig, "")).toBe(false);
  });

  it("receptor recusa assinatura inválida com 401 e aceita pedido válido com idempotência", async () => {
    const token = "tok_yampi_1234567890abcdef";
    const payload = JSON.stringify({
      event: "order.created",
      merchant: { id: 109111, alias: "expressiva" },
      resource: { id: 5001, number: "1005001", value_total: 159.9 },
    });

    const badRes = await yampiWebhookPost(makeWebhookRequest(token, payload, "errado"), {
      params: Promise.resolve({ token }),
    });
    expect(badRes.status).toBe(401);
    expect(emittedRpcCalls).toHaveLength(0);

    const sig = signYampi(payload, "segredo_yampi_super_forte");
    const okRes = await yampiWebhookPost(makeWebhookRequest(token, payload, sig), {
      params: Promise.resolve({ token }),
    });
    expect(okRes.status).toBe(200);
    expect(webhookLogs).toHaveLength(1);
    expect(emittedRpcCalls).toHaveLength(1);
    expect(emittedRpcCalls[0]?.params.p_event_type).toBe("yampi.order_created");

    // Reentrega idempotente não duplica evento no event_log
    const dupRes = await yampiWebhookPost(makeWebhookRequest(token, payload, sig), {
      params: Promise.resolve({ token }),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ data: { accepted: true, idempotent: true } });
    expect(emittedRpcCalls).toHaveLength(1);
  });

  it("ingere order.created com PIX pendente, cria contato, grava pedido sem PII e dispara order.created", async () => {
    const webhookBody = {
      event: "order.created",
      resource: {
        id: 8801,
        number: "8801",
        value_total: 197.5,
        status: { data: { alias: "waiting_payment" } },
        customer: {
          data: {
            id: 77,
            name: "João Expressiva",
            email: "joao@expressiva.com.br",
            phone: { full_number: "5511988887777" },
          },
        },
        transactions: {
          data: [
            {
              payment: { data: { alias: "pix", name: "Pix" } },
              metadata: {
                data: {
                  pix_code: "00020126580014br.gov.bcb.pix0136chave-pix",
                  pix_url: "https://seguro.yampi.com.br/pix/8801",
                },
              },
            },
          ],
        },
      },
    };

    const res = await processYampiEvent(avisoNoArquivo("yampi.order_created", webhookBody));
    expect(res).toEqual({
      consumer_key: YAMPI_ORDER_CONSUMER_KEY,
      status: "ok",
      detail: "pedido_gravado",
    });

    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.phone_number).toBe("+5511988887777");
    expect(contacts[0]?.source).toBe("yampi");
    expect(contacts[0]?.source_metadata).toEqual({ yampi_customer_id: "77" });

    expect(orders).toHaveLength(1);
    expect(orders[0]?.external_provider).toBe("yampi");
    expect(orders[0]?.status).toBe("pending");
    expect(orders[0]?.total_cents).toBe(19750);
    expect(JSON.stringify(orders[0]?.payload)).not.toContain("João Expressiva");
    expect(JSON.stringify(orders[0]?.payload)).not.toContain("joao@expressiva.com.br");

    expect(eventLogInserts).toHaveLength(1);
    expect(eventLogInserts[0]?.event_type).toBe("order.created");
    expect(eventLogInserts[0]?.entity_kind).toBe("contact");
    expect((eventLogInserts[0]?.payload as Record<string, unknown>)?.is_pix_pending).toBe(true);
    expect((eventLogInserts[0]?.payload as Record<string, unknown>)?.pix_code).toBe(
      "00020126580014br.gov.bcb.pix0136chave-pix",
    );

    // A condição "PIX pendente" que a TELA grava é texto ("true"/"false", o
    // `conditionSchema` só aceita string), e o evento leva booleano. O motor
    // monta o contexto com `event = payload` (lib/automation/engine.ts).
    const contexto = { event: eventLogInserts[0]?.payload };
    const pix = (valor: string) => [
      { field: "event.is_pix_pending", op: "eq" as const, value: valor },
    ];
    expect(evaluateConditions(pix("true"), contexto)).toBe(true);
    expect(evaluateConditions(pix("false"), contexto)).toBe(false);
  });

  it("ingere order.paid e order.status.updated com rastreio sem rebaixar status", async () => {
    contacts.push({
      id: "contact-1",
      organization_id: "org-1",
      phone_number: "+5511999990000",
    });

    const paidRes = await processYampiEvent(
      avisoNoArquivo("yampi.order_paid", {
        event: "order.paid",
        resource: {
          id: 9901,
          number: "9901",
          value_total: 250,
          status: { data: { alias: "paid" } },
          customer: { data: { phone: { full_number: "5511999990000" } } },
        },
      }),
    );
    expect(paidRes.status).toBe("ok");
    expect(orders[0]?.status).toBe("paid");
    expect(eventLogInserts.some((e) => e.event_type === "order.paid")).toBe(true);

    // Entrega atrasada de order.created não rebaixa pedido pago
    await processYampiEvent(
      avisoNoArquivo("yampi.order_created", {
        event: "order.created",
        resource: {
          id: 9901,
          number: "9901",
          value_total: 250,
          status: { data: { alias: "waiting_payment" } },
          customer: { data: { phone: { full_number: "5511999990000" } } },
        },
      }),
    );
    expect(orders[0]?.status).toBe("paid");

    // Atualização de rastreio dispara order.tracking_updated
    await processYampiEvent(
      avisoNoArquivo("yampi.order_status_updated", {
        event: "order.status.updated",
        resource: {
          id: 9901,
          number: "9901",
          value_total: 250,
          status: { data: { alias: "shipped" } },
          track_code: "BR123456789SP",
          track_url: "https://rastreio.correios.com.br/BR123456789SP",
          customer: { data: { phone: { full_number: "5511999990000" } } },
        },
      }),
    );
    expect(orders[0]?.status).toBe("shipped");
    expect(orders[0]?.tracking_code).toBe("BR123456789SP");
    const trackEvt = eventLogInserts.find((e) => e.event_type === "order.tracking_updated");
    expect(trackEvt).toBeDefined();
    expect((trackEvt?.payload as Record<string, unknown>)?.tracking_code).toBe("BR123456789SP");
  });

  it("ingere transaction.payment.refused e cart.abandoned e dispara eventos no CRM", async () => {
    const refusedRes = await processYampiEvent(
      avisoNoArquivo("yampi.transaction_payment_refused", {
        event: "transaction.payment.refused",
        resource: {
          id: 441,
          order_id: 8802,
          amount: 120.0,
          error_message: "Saldo insuficiente",
          payment: { data: { alias: "credit_card" } },
          customer: {
            data: {
              id: 55,
              name: "Ana",
              phone: { full_number: "5511977776666" },
            },
          },
        },
      }),
    );
    expect(refusedRes.status).toBe("ok");
    const refusedEvt = eventLogInserts.find((e) => e.event_type === "order.payment_refused");
    expect(refusedEvt).toBeDefined();
    expect((refusedEvt?.payload as Record<string, unknown>)?.refused_reason).toBe(
      "Saldo insuficiente",
    );

    const cartRes = await processYampiEvent(
      avisoNoArquivo("yampi.cart_abandoned", {
        event: "cart.abandoned",
        resource: {
          id: "cart-abc",
          value_total: 89.9,
          checkout_url: "https://loja.yampi.com.br/checkout/cart-abc",
          customer: {
            data: {
              name: "Carlos",
              phone: { full_number: "5511966665555" },
            },
          },
          items: {
            data: [{ sku: { data: { title: "Cartão de Visita 1000un" } } }],
          },
        },
      }),
    );
    expect(cartRes).toMatchObject({ status: "ok", detail: "carrinho_abandonado_emitido" });
    expect(contacts.map((c) => c.phone_number).sort()).toEqual([
      "+5511966665555",
      "+5511977776666",
    ]);
    const cartEvt = eventLogInserts.find((e) => e.event_type === "cart.abandoned");
    expect(cartEvt).toBeDefined();
    expect((cartEvt?.payload as Record<string, unknown>)?.checkout_url).toBe(
      "https://loja.yampi.com.br/checkout/cart-abc",
    );
    expect((cartEvt?.payload as Record<string, unknown>)?.items_summary).toBe(
      "Cartão de Visita 1000un",
    );
  });

  it("handler do dispatcher assina todos os eventos da Yampi", () => {
    expect(yampiOrderHandler.events).toEqual([...EVENTOS_YAMPI]);
    expect(yampiOrderHandler.naOrgParada).toBe("roda");
  });

  it("módulo desligado recusa webhook com 404 e worker devolve skipped", async () => {
    vi.mocked(moduloLigado).mockResolvedValue(false);
    const token = "tok_yampi_1234567890abcdef";
    const payload = JSON.stringify({ event: "order.created", resource: { id: 1 } });
    const sig = signYampi(payload, "segredo_yampi_super_forte");

    const res = await yampiWebhookPost(makeWebhookRequest(token, payload, sig), {
      params: Promise.resolve({ token }),
    });
    expect(res.status).toBe(404);

    const workerRes = await processYampiEvent(
      avisoNoArquivo("yampi.order_created", { resource: { id: 1 } }),
    );
    expect(workerRes).toEqual({
      consumer_key: YAMPI_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "modulo_desligado",
    });
  });

  it("o evento leva só identificadores; o corpo com os dados do cliente fica no arquivo do webhook", async () => {
    const token = "tok_yampi_1234567890abcdef";
    const payload = JSON.stringify({
      event: "order.created",
      merchant: { id: 1, alias: "expressiva" },
      resource: {
        id: 777,
        value_total: 100,
        shipping_address: { street: "Rua Secreta", number: "123", zipcode: "01001000" },
        note: "Portão azul",
        customer: {
          data: {
            id: 9,
            name: "Maria",
            email: "maria@exemplo.com",
            cpf: "12345678900",
            phone: { full_number: "5511999998888" },
          },
        },
      },
    });
    const sig = signYampi(payload, "segredo_yampi_super_forte");
    const res = await yampiWebhookPost(makeWebhookRequest(token, payload, sig), {
      params: Promise.resolve({ token }),
    });
    expect(res.status).toBe(200);
    const params = emittedRpcCalls[0]?.params ?? {};
    expect(Object.keys(params.p_payload as Record<string, unknown>).sort()).toEqual([
      "external_id",
      "webhook_event_id",
      "yampi_event",
    ]);
    expect((params.p_payload as Record<string, unknown>).webhook_event_id).toBe(webhookLogs[0]?.id);
    const noEvento = JSON.stringify([params.p_payload, params.p_metadata]);
    for (const pessoal of [
      "Maria",
      "maria@exemplo.com",
      "5511999998888",
      "Rua Secreta",
      "12345678900",
      "Portão azul",
    ]) {
      expect(noEvento).not.toContain(pessoal);
    }
    // O arquivo do webhook continua com o corpo: é de lá que o worker lê.
    expect(JSON.stringify(webhookLogs[0]?.payload_parsed)).toContain("maria@exemplo.com");
  });

  it("sem o corpo no arquivo (esvaziado pela retenção) ou de outra organização, o worker não grava nada", async () => {
    const corpo = {
      event: "cart.abandoned",
      resource: { id: 1, customer: { data: { phone: { full_number: "5511977776666" } } } },
    };
    const esvaziado = await processYampiEvent(avisoNoArquivo("yampi.cart_abandoned", null));
    expect(esvaziado).toEqual({
      consumer_key: YAMPI_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "corpo_do_aviso_indisponivel",
    });
    const deOutra = await processYampiEvent(avisoNoArquivo("yampi.cart_abandoned", corpo, "org-2"));
    expect(deOutra).toEqual({
      consumer_key: YAMPI_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "corpo_do_aviso_indisponivel",
    });
    expect(contacts).toHaveLength(0);
    expect(eventLogInserts).toHaveLength(0);
  });
});

describe("data e telefone da Yampi como vieram", () => {
  it("lê a data no fuso que vem junto; sem fuso ou sem data, nula", async () => {
    const { dataDaYampi } = await import("@/lib/yampi/payload");
    expect(
      dataDaYampi({ date: "2026-12-18 10:00:00.000000", timezone_type: 3, timezone: "America/Sao_Paulo" }),
    ).toBe("2026-12-18T13:00:00.000Z");
    expect(dataDaYampi({ date: "2026-12-18 10:00:00.000000", timezone_type: 1, timezone: "-03:00" })).toBe(
      "2026-12-18T13:00:00.000Z",
    );
    expect(dataDaYampi({ date: "2026-12-18 10:00:00", timezone: "UTC" })).toBe("2026-12-18T10:00:00.000Z");
    expect(dataDaYampi("2026-12-18T10:00:00-03:00")).toBe("2026-12-18T13:00:00.000Z");
    expect(dataDaYampi("2026-12-18T10:00:00.123456Z")).toBe("2026-12-18T10:00:00.123Z");
    // Hora de parede sem fuso: não se chuta o do servidor.
    expect(dataDaYampi({ date: "2026-12-18 10:00:00" })).toBeNull();
    expect(dataDaYampi("2026-12-18 10:00:00")).toBeNull();
    expect(dataDaYampi({ date: "2026-12-18 10:00:00", timezone: "Fuso/Inventado" })).toBeNull();
    expect(dataDaYampi(undefined)).toBeNull();
    expect(dataDaYampi({ date: "lixo", timezone: "UTC" })).toBeNull();
  });

  it("o payload do pedido não leva o rastreio (ele mora só na coluna, que a supressão zera)", async () => {
    const { parseYampiOrder } = await import("@/lib/yampi/payload");
    const pedido = parseYampiOrder(
      {
        event: "order.status.updated",
        resource: { id: 1, status: { data: { alias: "shipped" } }, track_code: "BR1SP", track_url: "https://r.exemplo/BR1SP" },
      },
      "yampi.order_status_updated",
    );
    expect(pedido?.trackingCode).toBe("BR1SP");
    expect(pedido?.payload).not.toHaveProperty("tracking_code");
    expect(pedido?.payload).not.toHaveProperty("tracking_url");
  });

  it("a data gravada do pedido segue a leitura de sempre; a data sem fuso só fica de fora da referência", async () => {
    const { parseYampiOrder } = await import("@/lib/yampi/payload");
    const pedido = parseYampiOrder(
      { event: "order.created", resource: { id: 2, created_at: { date: "2026-01-01 10:00:00.000000" } } },
      "yampi.order_created",
    );
    expect(pedido?.orderedAt).toBe(new Date("2026-01-01T10:00:00.000").toISOString());
    expect(pedido?.createdAtRemote).toBeNull();
  });

  it("o telefone sem DDI ganha o 55; com + fica como veio", async () => {
    const { telefoneDoClienteYampi } = await import("@/lib/yampi/payload");
    expect(telefoneDoClienteYampi("11987654321")).toBe("+5511987654321");
    expect(telefoneDoClienteYampi("(11) 98765-4321")).toBe("+5511987654321");
    expect(telefoneDoClienteYampi("011987654321")).toBe("+5511987654321");
    expect(telefoneDoClienteYampi("1133334444")).toBe("+551133334444");
    expect(telefoneDoClienteYampi("5511987654321")).toBe("+5511987654321");
    expect(telefoneDoClienteYampi("+12125551234")).toBe("+12125551234");
    expect(telefoneDoClienteYampi("123")).toBeNull();
    expect(telefoneDoClienteYampi(null)).toBeNull();
  });

  it("pedido com o ddd e o número separados vira contato com o 55", async () => {
    webhookLogs = [];
    orders = [];
    contacts = [];
    eventLogInserts = [];
    vi.mocked(createAdminClient).mockReturnValue(
      makeFakeAdmin() as unknown as ReturnType<typeof createAdminClient>,
    );
    vi.mocked(moduloLigado).mockResolvedValue(true);
    await processYampiEvent(
      avisoNoArquivo("yampi.order_created", {
        event: "order.created",
        resource: {
          id: 7001,
          value_total: 10,
          status: { data: { alias: "waiting_payment" } },
          customer: { data: { id: 7001, name: "Sem DDI", phone: { ddd: "11", number: "987650001" } } },
        },
      }),
    );
    expect(contacts.map((c) => c.phone_number)).toEqual(["+5511987650001"]);
  });
});
