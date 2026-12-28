// @vitest-environment node
/**
 * O PEDIDO ATUALIZADO TAMBÉM MUDA A LINHA (#5315).
 *
 * O defeito medido: `lib/loja-integrada/config.ts` emite
 * `loja_integrada.order_updated` para o slug `pedido-atualizado`, mas o handler
 * só registrava `order_created` e o worker devolvia `skipped /
 * evento_nao_consumido`. Resultado: pedido pago, enviado ou cancelado nunca
 * chegava a `orders`.
 *
 * Este arquivo prova os três desfechos do parecer:
 *   1. pago, enviado e cancelado ATUALIZAM a linha certa;
 *   2. status não regride numa reentrega atrasada (o worker já tinha
 *      `statusSemVoltar`, aqui a guarda de evento não pode furá-la);
 *   3. o telefone do corpo liga o pedido ao contato — a cascata da LGPD acha a
 *      linha por `contact_id` — e uma reentrega DEPOIS da anonimização não
 *      ressuscita o cliente nem o corpo cru.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const h = vi.hoisted(() => ({
  linhas: [] as Array<Record<string, unknown>>,
  avisos: [] as Array<Record<string, unknown>>,
  upserts: [] as Array<{ linha: Record<string, unknown>; opcoes: Record<string, unknown> }>,
  contato: null as { id: string; phone_number: string | null; is_anonymized: boolean | null } | null,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela !== "orders" && tabela !== "webhook_events_log") throw new Error(`tabela inesperada: ${tabela}`);
      const linhas = tabela === "orders" ? h.linhas : h.avisos;
      const filtros: Array<[string, unknown]> = [];
      const consulta = {
        select: () => consulta,
        eq(coluna: string, valor: unknown) {
          filtros.push([coluna, valor]);
          return consulta;
        },
        maybeSingle: async () => ({
          data: linhas.find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
          error: null,
        }),
        upsert: async (linha: Record<string, unknown>, opcoes: Record<string, unknown> = {}) => {
          h.upserts.push({ linha, opcoes });
          const chave = (l: Record<string, unknown>) =>
            [
              l.organization_id,
              l.external_provider,
              l.external_id,
            ].join("|");
          const existente = h.linhas.findIndex((l) => chave(l) === chave(linha));
          if (existente >= 0) h.linhas[existente] = { ...h.linhas[existente], ...linha };
          else h.linhas.push({ ...linha });
          return { data: null, error: null };
        },
      };
      return consulta;
    },
  }),
}));

vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefoneComAnonimizacao: vi.fn(async () => h.contato),
}));

import type { EventRow } from "@/lib/event-log/dispatcher";
import { lojaIntegradaOrderHandler } from "@/workers/loja-integrada-order.handler";
import { processLojaIntegradaOrderCreated } from "@/workers/loja-integrada-order-worker";

const PEDIDO_BASE = {
  id: 9001,
  numero: "9001",
  valor_total: 259.9,
  moeda: "BRL",
  cliente: {
    id: 412,
    nome: "Maria",
    email: "maria@exemplo.com.br",
    telefone_celular: "11987654321",
  },
  pagamentos: [{ forma_pagamento: { nome: "Pix" } }],
  data_criacao: "2026-11-28T14:03:05-03:00",
};

function pedidoEm(situacao: Record<string, unknown>) {
  return { ...PEDIDO_BASE, situacao };
}

function evento(
  payload: Record<string, unknown>,
  eventType = "loja_integrada.order_updated",
): EventRow {
  return {
    id: "ev-5315-atualizado",
    organization_id: "org-1",
    event_type: eventType,
    entity_kind: "loja_integrada_webhook",
    entity_id: null,
    payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-11-28T17:03:06.000Z",
  };
}

function eventoArquivado(payload: Record<string, unknown>, eventType = "loja_integrada.order_updated"): EventRow {
  const id = `aviso-${h.avisos.length + 1}`;
  h.avisos.push({ id, organization_id: "org-1", payload_parsed: payload });
  return evento({ webhook_event_log_id: id, pedido_id: "9001" }, eventType);
}

function linhaExistente(over: Record<string, unknown> = {}) {
  return {
    id: "pedido-1",
    organization_id: "org-1",
    external_provider: "external",
    external_id: "loja_integrada:9001",
    contact_id: "contato-9",
    status: "pending",
    ...over,
  };
}

const PAGO = { id: 5, codigo: "pedido_pago", nome: "Pedido pago", aprovado: true };
const ENVIADO = { id: 7, codigo: "pedido_enviado", nome: "Pedido enviado", aprovado: true };
const CANCELADO = { id: 8, codigo: "pedido_cancelado", nome: "Pedido cancelado", cancelado: true };

beforeEach(() => {
  h.linhas = [];
  h.avisos = [];
  h.upserts = [];
  h.contato = null;
});

describe("loja_integrada.order_updated atualiza a linha do pedido", () => {
  it("o handler declara o atualizado ao dispatcher (não só o criado)", () => {
    expect(lojaIntegradaOrderHandler.events).toContain("loja_integrada.order_updated");
  });

  it("pago atualiza a linha que estava pendente", async () => {
    h.linhas.push(linhaExistente());

    const r = await processLojaIntegradaOrderCreated(evento(pedidoEm(PAGO)));

    expect(r).toMatchObject({ status: "ok", detail: "pedido_atualizado" });
    expect(h.linhas).toHaveLength(1);
    expect(h.linhas[0]).toMatchObject({
      external_id: "loja_integrada:9001",
      status: "paid",
      contact_id: "contato-9",
    });
  });

  it("enviado atualiza a linha paga", async () => {
    h.linhas.push(linhaExistente({ status: "paid" }));

    const r = await processLojaIntegradaOrderCreated(evento(pedidoEm(ENVIADO)));

    expect(r.status).toBe("ok");
    expect(h.linhas[0]?.status).toBe("shipped");
    expect(h.linhas[0]?.fulfillment_status).toBe("shipped");
  });

  it("cancelado atualiza a linha enviada", async () => {
    h.linhas.push(linhaExistente({ status: "shipped" }));

    const r = await processLojaIntegradaOrderCreated(evento(pedidoEm(CANCELADO)));

    expect(r.status).toBe("ok");
    expect(h.linhas[0]?.status).toBe("cancelled");
  });

  it("um updated atrasado de 'aguardando pagamento' NÃO rebaixa pedido pago", async () => {
    h.linhas.push(linhaExistente({ status: "paid" }));

    await processLojaIntegradaOrderCreated(
      evento(pedidoEm({ id: 1, codigo: "pedido_criado", nome: "Aguardando pagamento" })),
    );

    expect(h.linhas[0]?.status).toBe("paid");
  });

  it.each([
    ["earlier paid status", PAGO],
    ["the same shipped status", ENVIADO],
  ])("preserves the latest archived order snapshot when a delayed event has %s", async (_label, oldStatus) => {
    const latest = {
      ...pedidoEm(ENVIADO),
      valor_total: 259.9,
      data_modificacao: "2026-11-28T14:10:00-03:00",
    };
    const stale = {
      ...pedidoEm(oldStatus),
      valor_total: 180,
      pagamentos: [{ forma_pagamento: { nome: "Cartão" } }],
      data_modificacao: "2026-11-28T14:05:00-03:00",
    };
    expect((await processLojaIntegradaOrderCreated(eventoArquivado(latest))).status).toBe("ok");
    const saved = h.linhas[0];
    expect(saved).toMatchObject({
      status: "shipped",
      fulfillment_status: "shipped",
      total_cents: 25990,
      payment_method: "Pix",
      updated_at_remote: "2026-11-28T17:10:00.000Z",
    });

    expect(await processLojaIntegradaOrderCreated(eventoArquivado(stale))).toMatchObject({
      status: "skipped", detail: "pedido_desatualizado",
    });

    expect(h.linhas).toEqual([saved]);
    expect(h.upserts).toHaveLength(1);

    const newer = { ...latest, valor_total: 275, data_modificacao: "2026-11-28T17:15:00Z" };
    expect((await processLojaIntegradaOrderCreated(eventoArquivado(newer))).status).toBe("ok");
    expect(h.linhas[0]).toMatchObject({ total_cents: 27500, updated_at_remote: "2026-11-28T17:15:00.000Z" });
    expect(h.upserts).toHaveLength(2);
  });

  it.each([
    ["no modification time", undefined],
    ["an invalid modification time", "not a date"],
  ])("keeps the last known modification time if a later notice has %s", async (_label, time) => {
    const initial = { ...pedidoEm(PAGO), data_modificacao: "2026-11-28T14:10:00-03:00" };
    const undated = { ...pedidoEm(ENVIADO), data_modificacao: time };
    await processLojaIntegradaOrderCreated(eventoArquivado(initial));
    expect((await processLojaIntegradaOrderCreated(eventoArquivado(undated))).status).toBe("ok");
    expect(h.linhas[0]).toMatchObject({
      status: "shipped",
      updated_at_remote: "2026-11-28T17:10:00.000Z",
    });
  });

  it("does not use a legacy fallback timestamp to discard a dated notice", async () => {
    h.linhas.push(linhaExistente({
      status: "paid",
      updated_at_remote: "2026-11-29T18:00:00.000Z",
      payload: { data_modificacao: "not a date", platform: "loja_integrada" },
    }));
    const dated = { ...pedidoEm(ENVIADO), data_modificacao: "2026-11-28T14:10:00-03:00" };

    expect((await processLojaIntegradaOrderCreated(eventoArquivado(dated))).status).toBe("ok");
    expect(h.linhas[0]).toMatchObject({ status: "shipped", updated_at_remote: "2026-11-28T17:10:00.000Z" });
  });

  it("os DOIS eventos entram no consumidor; outro evento continua skipped", async () => {
    expect((await processLojaIntegradaOrderCreated(evento(pedidoEm(PAGO)))).status).toBe("ok");
    expect(
      (await processLojaIntegradaOrderCreated(evento(pedidoEm(PAGO), "loja_integrada.order_paid")))
        .detail,
    ).toBe("evento_nao_consumido");
  });
});

describe("LGPD: o pedido nasce dentro do alcance da cascata", () => {
  it("telefone do corpo acha o contato e o worker grava contact_id", async () => {
    h.contato = { id: "contato-9", phone_number: "11987654321", is_anonymized: false };

    await processLojaIntegratedUpdate(pedidoEm(PAGO));

    expect(h.linhas[0]?.contact_id).toBe("contato-9");
    expect(h.linhas[0]?.customer_external_id).toBe("412");
    // O dado pessoal mora nas chaves que a cascata da LGPD remove, nunca nas
    // do corpo cru (`cliente`), que ela não conhece.
    const payload = h.linhas[0]?.payload as Record<string, unknown>;
    expect(payload).not.toHaveProperty("cliente");
    expect((payload.customer as Record<string, unknown>).nome).toBe("Maria");
  });

  it("reentrega depois da anonimização NÃO devolve dado pessoal", async () => {
    // A cascata já passou: a ficha está anonimizada e a linha perdeu o contato.
    h.contato = { id: "contato-9", phone_number: null, is_anonymized: true };
    h.linhas.push(
      linhaExistente({ contact_id: null, customer_external_id: null, is_anonymized: true }),
    );

    await processLojaIntegratedUpdate(pedidoEm(PAGO));

    const ultimo = h.upserts.at(-1)?.linha ?? {};
    expect(ultimo.contact_id).toBeNull();
    expect(ultimo.customer_external_id).toBeNull();
    // A linha já anonimizada não recebe `payload` de novo: o que a cascata
    // gravou fica. O corpo cru do webhook não volta para o banco.
    expect(ultimo).not.toHaveProperty("payload");
    expect(h.linhas[0]?.payload).toBeUndefined();
  });

  it("pedido NOVO de contato já anonimizado entra sem o corpo pessoal", async () => {
    h.contato = { id: "contato-9", phone_number: null, is_anonymized: true };

    await processLojaIntegratedUpdate(pedidoEm(PAGO));

    const linha = h.linhas[0] ?? {};
    expect(linha.contact_id).toBeNull();
    expect(linha.customer_external_id).toBeNull();
    const payload = linha.payload as Record<string, unknown>;
    expect(payload).not.toHaveProperty("cliente");
    expect(JSON.stringify(payload)).not.toContain("maria@exemplo.com.br");
    expect(JSON.stringify(payload)).not.toContain("11987654321");
    expect(payload.situacao).toBeTruthy();
  });

  it("a cascata do banco encontra as orders por contact_id (a linha que o worker grava)", () => {
    const sql = readFileSync(resolve(process.cwd(), "supabase/baseline.sql"), "utf8");
    const definicao = sql.slice(
      sql.lastIndexOf("create or replace function public.fn_lgpd_cascade_redact_contact"),
    );
    expect(definicao).toMatch(/update\s+(public\.)?orders/i);
    expect(definicao).toMatch(/contact_id\s*=\s*p_contact_id/i);
  });
});

async function processLojaIntegratedUpdate(payload: Record<string, unknown>) {
  return processLojaIntegradaOrderCreated(evento(payload));
}
