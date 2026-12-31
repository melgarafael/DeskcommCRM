// @vitest-environment node
/**
 * O PEDIDO DA LOJA INTEGRADA ENTRA PELO MESMO CAMINHO DO DA NUVEMSHOP (#5315).
 *
 * O molde é o consumidor da Nuvemshop (#5439): webhook autenticado → evento no
 * `event_log` → worker traduz o payload para uma linha de `orders`, com upsert
 * pela chave natural. Este arquivo prende as quatro garantias do molde:
 *
 *   1. AVISO AUTENTICADO — sem o segredo, ou com segredo errado, a rota recusa
 *      (401) e NADA é gravado: nem trilha, nem evento, nem pedido;
 *   2. IDEMPOTÊNCIA — duas entregas do mesmo pedido = UMA linha (upsert por
 *      `organization_id, external_provider, external_id`);
 *   3. ORGANIZAÇÃO PARADA — o handler é `naOrgParada: "roda"` (escrita interna
 *      de uma linha, sem rede), e o registry o conhece;
 *   4. FALHA DE BANCO NÃO É LOG — o handler devolve `status: "error"` e o
 *      reenvio grava (lição do CR #5376: erro engolido virava pedido perdido).
 *
 * SABOTAGEM que este arquivo pega:
 *   - removendo `segredoConfere` da rota (ou aceitando `!token`), os casos
 *     "sem assinatura" e "assinatura errada" reprovam com 200/gravação;
 *   - trocando o upsert por insert (ou tirando `onConflict`), o caso de
 *     reentrega reprova com 2 linhas;
 *   - trocando `status: "error"` por um `console.error` + `ok`, o caso de
 *     falha de banco reprova.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  linhas: [] as Array<Record<string, unknown>>,
  upserts: [] as Array<{ linha: Record<string, unknown>; opcoes: Record<string, unknown> }>,
  inserts: [] as Array<{ tabela: string; linha: Record<string, unknown> }>,
  emissoes: [] as Array<Record<string, unknown>>,
  falhaDaLeitura: null as string | null,
  falhaDoUpsert: null as string | null,
  falhaDaEmissao: null as string | null,
  segredoIlegivel: false,
  integracao: {
    id: "integracao-1",
    organization_id: "org-1",
    webhook_secret_encrypted: "cifrado",
  } as Record<string, unknown> | null,
}));

const SEGREDO = "segredo-da-loja-integrada-0001";
const TOKEN = "x-loja-integrada-token";
const LOJA = "x-loja-integrada-loja";

function chaveDe(linha: Record<string, unknown>, onConflict?: string): string {
  const colunas = (onConflict ?? Object.keys(linha).join(",")).split(",");
  return colunas.map((c) => String(linha[c.trim()])).join("|");
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela === "tenant_integrations") {
        const consulta = {
          select: () => consulta,
          eq: () => consulta,
          maybeSingle: async () => ({ data: h.integracao, error: null }),
        };
        return consulta;
      }
      if (tabela === "webhook_events_log") {
        return {
          insert: (linha: Record<string, unknown>) => {
            h.inserts.push({ tabela, linha });
            const fim = {
              select: () => fim,
              single: async () => ({ data: { id: `aviso-${h.inserts.length}` }, error: null }),
            };
            return fim;
          },
        };
      }
      if (tabela === "orders") {
        const filtros: Array<[string, unknown]> = [];
        const consulta = {
          select: () => consulta,
          eq(coluna: string, valor: unknown) {
            filtros.push([coluna, valor]);
            return consulta;
          },
          maybeSingle: async () => {
            if (h.falhaDaLeitura) return { data: null, error: { message: h.falhaDaLeitura } };
            const achada = h.linhas.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null;
            return { data: achada, error: null };
          },
          upsert: async (linha: Record<string, unknown>, opcoes: Record<string, unknown> = {}) => {
            h.upserts.push({ linha, opcoes });
            if (h.falhaDoUpsert) return { data: null, error: { message: h.falhaDoUpsert } };
            const chave = chaveDe(linha, opcoes.onConflict as string | undefined);
            const existente = h.linhas.findIndex(
              (l) => chaveDe(l, opcoes.onConflict as string | undefined) === chave,
            );
            if (existente >= 0) h.linhas[existente] = { ...h.linhas[existente], ...linha };
            else h.linhas.push({ ...linha });
            return { data: null, error: null };
          },
        };
        return consulta;
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "fn_decrypt_oauth") {
        return h.segredoIlegivel
          ? { data: null, error: { message: "ilegivel" } }
          : { data: SEGREDO, error: null };
      }
      if (nome === "emit_event") {
        if (h.falhaDaEmissao) return { data: null, error: { message: h.falhaDaEmissao } };
        h.emissoes.push(args);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

// O gate do módulo é medido em `app/api/v1/webhooks/loja-integrada/route.test.ts`;
// aqui ele fica ligado para o caminho feliz continuar sendo o do webhook.
vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return { ...original, moduloLigado: vi.fn(async () => true) };
});

import type { EventRow } from "@/lib/event-log/dispatcher";
import { getRegisteredHandlers } from "@/lib/event-log/dispatcher";
import { ensureHandlersRegistered } from "@/lib/event-log/register-handlers";
import { POST } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";
import {
  LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
  processLojaIntegradaOrderCreated,
} from "@/workers/loja-integrada-order-worker";
import { lojaIntegradaOrderHandler } from "@/workers/loja-integrada-order.handler";

/** Formato do pedido no webhook da Loja Integrada (API v1). */
const PEDIDO = {
  id: 9001,
  numero: "9001",
  valor_total: 259.9,
  moeda: "BRL",
  cliente: { id: 412, nome: "Maria", email: "maria@exemplo.com.br" },
  situacao: {
    id: 5,
    codigo: "pedido_enviado",
    nome: "Pedido enviado",
    aprovado: true,
    cancelado: false,
    final: false,
  },
  pagamentos: [{ forma_pagamento: { nome: "Pix" } }],
  data_criacao: "2026-11-28T14:03:05-03:00",
  data_modificacao: "2026-11-28T14:05:00-03:00",
};

function evento(payload: Record<string, unknown> = PEDIDO): EventRow {
  return {
    id: "ev-5315",
    organization_id: "org-1",
    event_type: "loja_integrada.order_created",
    entity_kind: "loja_integrada_webhook",
    entity_id: null,
    payload,
    metadata: { external_id: "loja_integrada.order_created:12345:9001", store_id: "12345" },
    consumed_by: [],
    attempts: 0,
    created_at: "2026-11-28T17:03:06.000Z",
  };
}

function pedidoNaRota(
  corpo: unknown,
  opcoes: { token?: string | null; loja?: string } = {},
): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set(LOJA, opcoes.loja ?? "12345");
  const token = opcoes.token === undefined ? SEGREDO : opcoes.token;
  if (token !== null) headers.set(TOKEN, token);
  return new NextRequest("http://localhost/api/v1/webhooks/loja-integrada/pedido-criado", {
    method: "POST",
    headers,
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
}

const CTX = { params: Promise.resolve({ event: "pedido-criado" }) };

beforeEach(() => {
  h.linhas = [];
  h.upserts = [];
  h.inserts = [];
  h.emissoes = [];
  h.falhaDaLeitura = null;
  h.falhaDoUpsert = null;
  h.falhaDaEmissao = null;
  h.segredoIlegivel = false;
  h.integracao = {
    id: "integracao-1",
    organization_id: "org-1",
    webhook_secret_encrypted: "cifrado",
  };
});

describe("rota do webhook da Loja Integrada", () => {
  it("aviso com o segredo certo é aceito, registra a trilha e emite o evento", async () => {
    const resposta = await POST(pedidoNaRota(PEDIDO), CTX);

    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ data: { accepted: true } });
    expect(h.emissoes).toHaveLength(1);
    expect(h.emissoes[0]).toMatchObject({
      p_event_type: "loja_integrada.order_created",
      p_organization_id: "org-1",
      p_metadata: { store_id: "12345" },
    });
    expect(h.inserts).toHaveLength(1);
    expect(h.inserts[0]?.linha).toMatchObject({
      provider: "loja_integrada",
      event_type: "loja_integrada.order_created",
      valid_signature: true,
    });
    // O segredo NUNCA vai para a trilha, nem em header nem em coluna.
    const cabecalhos = h.inserts[0]?.linha.headers as Record<string, string>;
    expect(Object.keys(cabecalhos).map((k) => k.toLowerCase())).not.toContain(TOKEN);
    expect(h.inserts[0]?.linha.signature_header).toBeNull();
  });

  it("sem assinatura recusa (401) e NÃO grava nada", async () => {
    const resposta = await POST(pedidoNaRota(PEDIDO, { token: null }), CTX);

    expect(resposta.status).toBe(401);
    expect(h.inserts).toHaveLength(0);
    expect(h.emissoes).toHaveLength(0);
    expect(h.linhas).toHaveLength(0);
  });

  it("assinatura errada recusa (401) e NÃO grava nada", async () => {
    const resposta = await POST(pedidoNaRota(PEDIDO, { token: "segredo-errado" }), CTX);

    expect(resposta.status).toBe(401);
    expect(h.inserts).toHaveLength(0);
    expect(h.emissoes).toHaveLength(0);
    expect(h.linhas).toHaveLength(0);
  });

  it("segredo ilegível falha fechado (500) sem gravar", async () => {
    h.segredoIlegivel = true;
    const resposta = await POST(pedidoNaRota(PEDIDO), CTX);

    expect(resposta.status).toBe(500);
    expect(h.inserts).toHaveLength(0);
    expect(h.emissoes).toHaveLength(0);
  });

  it("payload que não é JSON não grava nada (400)", async () => {
    const resposta = await POST(pedidoNaRota("{nao-e-json"), CTX);

    expect(resposta.status).toBe(400);
    expect(h.inserts).toHaveLength(0);
    expect(h.emissoes).toHaveLength(0);
  });
});

describe("loja_integrada.order_created grava em orders", () => {
  it("o handler está declarado para o evento e roda com a organização parada", () => {
    ensureHandlersRegistered();
    expect(lojaIntegradaOrderHandler.key).toBe(LOJA_INTEGRADA_ORDER_CONSUMER_KEY);
    expect(lojaIntegradaOrderHandler.events).toEqual([
      "loja_integrada.order_created",
      "loja_integrada.order_updated",
    ]);
    expect(lojaIntegradaOrderHandler.naOrgParada).toBe("roda");
    expect(getRegisteredHandlers().map((handler) => handler.key)).toContain(
      LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
    );
  });

  it("uma entrega grava a linha do pedido que o webhook trouxe", async () => {
    const r = await processLojaIntegradaOrderCreated(evento());

    expect(r).toEqual({
      consumer_key: LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
      status: "ok",
      detail: "pedido_gravado",
    });
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]).toMatchObject({
      organization_id: "org-1",
      external_provider: "external",
      external_id: "loja_integrada:9001",
      customer_external_id: "412",
      contact_id: null,
      status: "shipped",
      total_cents: 25990,
      currency: "BRL",
      payment_method: "Pix",
      fulfillment_status: "shipped",
      ordered_at: "2026-11-28T17:03:05.000Z",
      updated_at_remote: "2026-11-28T17:05:00.000Z",
    });
    const payload = h.linhas[0]?.payload as Record<string, unknown>;
    expect(payload.platform).toBe("loja_integrada");
    expect(payload.id).toBe(9001);
    expect(h.upserts[0]?.opcoes.onConflict).toBe(
      "organization_id,external_provider,external_id",
    );
  });

  it("duas entregas do MESMO pedido = uma linha só (idempotente)", async () => {
    const primeira = await processLojaIntegradaOrderCreated(evento());
    const segunda = await processLojaIntegradaOrderCreated(evento());

    expect(primeira.status).toBe("ok");
    expect(segunda.status).toBe("ok");
    expect(segunda.detail).toBe("pedido_atualizado");
    expect(h.upserts).toHaveLength(2);
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]?.external_id).toBe("loja_integrada:9001");
  });

  it("falha de banco devolve error (não log) e o reenvio grava", async () => {
    h.falhaDoUpsert = "connection reset by peer";
    const primeira = await processLojaIntegradaOrderCreated(evento());

    expect(primeira).toEqual({
      consumer_key: LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
      status: "error",
      detail: "connection reset by peer",
    });
    expect(h.linhas).toHaveLength(0);

    // O evento volta na reentrega: o mesmo pedido, agora com o banco de pé.
    h.falhaDoUpsert = null;
    const segunda = await processLojaIntegradaOrderCreated(evento());

    expect(segunda.status).toBe("ok");
    expect(h.linhas).toHaveLength(1);
  });

  it("falha de leitura também é error, não silêncio", async () => {
    h.falhaDaLeitura = "timeout acquiring connection";
    const r = await processLojaIntegradaOrderCreated(evento());

    expect(r.status).toBe("error");
    expect(r.detail).toBe("timeout acquiring connection");
    expect(h.linhas).toHaveLength(0);
  });

  it("entrega atrasada de created não rebaixa pedido pago nem solta o contato", async () => {
    h.linhas.push({
      id: "pedido-1",
      organization_id: "org-1",
      external_provider: "external",
      external_id: "loja_integrada:9001",
      contact_id: "contato-9",
      status: "paid",
      total_cents: 25990,
    });

    const r = await processLojaIntegradaOrderCreated(
      evento({
        ...PEDIDO,
        situacao: {
          id: 1,
          codigo: "pedido_criado",
          nome: "Aguardando pagamento",
          aprovado: false,
          cancelado: false,
          final: false,
        },
      }),
    );
    expect(r.status).toBe("ok");
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]?.status).toBe("paid");
    expect(h.linhas[0]?.contact_id).toBe("contato-9");
  });

  it("payload sem id externo não grava linha órfã (lacuna declarada)", async () => {
    const r = await processLojaIntegradaOrderCreated(evento({ valor_total: 10, situacao: {} }));

    expect(r).toEqual({
      consumer_key: LOJA_INTEGRADA_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "pedido_sem_id_externo",
    });
    expect(h.linhas).toHaveLength(0);
  });
});
