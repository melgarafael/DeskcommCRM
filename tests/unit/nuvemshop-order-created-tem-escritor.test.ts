// @vitest-environment node
/**
 * O PEDIDO DA NUVEMSHOP PRECISA TER ESCRITOR (#5435).
 *
 * O webhook da Nuvemshop NÃO manda o pedido: manda `{ store_id, event, id }`,
 * e `id` é o id do pedido na loja (documentação da plataforma). A primeira
 * versão do consumidor tratava esse corpo como se fosse o pedido e gravava uma
 * linha de R$ 0,00, pendente e sem cliente — e o teste antigo passava porque o
 * fixture era um pedido completo que o receiver nunca emite.
 *
 * Por isso o caso principal daqui parte do CORPO CRU do webhook e simula a
 * resposta da API da loja (`GET /orders/{id}`). O que este arquivo prende:
 *   1. o `id` do webhook vira a busca na API, e o corpo da API vira a linha;
 *   2. `customer_external_id` é o id do cliente NA LOJA — é por ele que a
 *      exportação de LGPD acha o pedido;
 *   3. o contato é procurado SÓ na mesma organização (id da loja → e-mail →
 *      telefone). Sem correspondência, `contact_id` é NULO e nenhum contato é
 *      criado;
 *   4. se a API falhar, o resultado é `error` — o evento NÃO é consumido e o
 *      dreno reagenda (perder o pedido é pior do que processá-lo tarde);
 *   5. duas entregas do mesmo pedido = UMA linha, e um `created` atrasado não
 *      rebaixa pedido pago nem solta o contato;
 *   6. o limite de 2 req/s por loja é respeitado pelo que o handler usa;
 *   7. `orders.payload` guarda só campos do pedido: nenhum dado pessoal do
 *      cliente, que a anonimização de LGPD não alcançaria depois.
 *
 * Sabotagem que este arquivo pega (medida): voltar a traduzir o `payload` do
 * evento como pedido — sem a busca na API — deixa o pedido com total 0 e sem
 * `customer_external_id`, e o primeiro caso reprova. Remover o `onConflict` do
 * upsert duplica a linha na segunda entrega e o caso de idempotência reprova.
 * Voltar a gravar o corpo inteiro da API em `payload` reprova o caso 7.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import { comLimiteDaLoja, esperaAteVez } from "@/lib/nuvemshop/limite-de-requisicoes";
import {
  EVENTOS_DO_PEDIDO,
  NUVEMSHOP_ORDER_CONSUMER_KEY,
  processNuvemshopOrderCreated,
} from "@/workers/nuvemshop-order-worker";
import { nuvemshopOrderHandler } from "@/workers/nuvemshop-order.handler";

type Linha = Record<string, unknown>;

let orders: Linha[] = [];
let contacts: Linha[] = [];
let upserts: Array<{ linha: Linha; opcoes: Record<string, unknown> }> = [];
let insertsDeContato: Linha[] = [];
let integracaoDaLoja: Linha | null = {
  id: "integracao-1",
  organization_id: "org-1",
  provider: "nuvemshop",
  status: "healthy",
  store_metadata: { store_id: "55" },
  oauth_access_token_encrypted: "cifrado",
};

/**
 * O corpo que o receiver repassa ao `event_log` (`p_payload: body`): é SÓ isto
 * que a Nuvemshop manda em webhook de pedido.
 */
const CORPO_DO_WEBHOOK = { store_id: 55, event: "order/created", id: 9001 };

/** A resposta de `GET /orders/9001` na API da loja (pedido inteiro). */
const PEDIDO_DA_API = {
  id: 9001,
  status: "open",
  payment_status: "paid",
  shipping_status: "unpacked",
  total: "259.90",
  currency: "BRL",
  customer: { id: 412, email: "Cliente@Exemplo.com", phone: "+55 (11) 99999-8888" },
  contact_email: "cliente@exemplo.com",
  contact_phone: "+55 11 99999-8888",
  contact_name: "Maria Cliente",
  contact_identification: "12345678909",
  shipping_address: { name: "Maria Cliente", address: "Rua das Flores", number: "10" },
  billing_address: "Rua das Flores",
  note: "entregar para Maria",
  gateway_name: "Mercado Pago",
  created_at: "2026-11-28T14:03:05+0000",
  updated_at: "2026-11-28T14:05:00+0000",
};

function valorDaColuna(linha: Linha, coluna: string): unknown {
  if (coluna === "source_metadata->>nuvemshop_customer_id") {
    return (linha.source_metadata as Record<string, unknown> | undefined)?.[
      "nuvemshop_customer_id"
    ];
  }
  return linha[coluna];
}

function clienteFalso() {
  return {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      const linhasDaTabela = () =>
        tabela === "contacts" ? contacts : tabela === "orders" ? orders : [];
      const q: Record<string, unknown> = {
        select: () => q,
        eq(coluna: string, valor: unknown) {
          filtros.push([coluna, valor]);
          return q;
        },
        maybeSingle: async () => {
          if (tabela === "tenant_integrations") {
            return { data: integracaoDaLoja, error: null };
          }
          const achada =
            (linhasDaTabela() as Linha[]).find((l) =>
              filtros.every(([coluna, valor]) => valorDaColuna(l, coluna) === valor),
            ) ?? null;
          return { data: achada, error: null };
        },
        insert: async (linha: Linha) => {
          // Criar contato aqui seria o defeito: registra e devolve a linha.
          if (tabela === "contacts") insertsDeContato.push({ ...linha });
          return { data: null, error: null };
        },
        upsert: async (linha: Linha, opcoes: Record<string, unknown> = {}) => {
          upserts.push({ linha, opcoes });
          // Sem `onConflict` o PostgREST cai na chave primária; a linha não
          // tem `id` gerado por nós, então é INSERT — a duplicata aparece,
          // como apareceria no banco.
          if (!opcoes.onConflict) {
            orders.push({ ...linha });
            return { data: null, error: null };
          }
          const colunas = String(opcoes.onConflict).split(",");
          const chave = (l: Linha) => colunas.map((c) => String(l[c.trim()])).join("|");
          const i = orders.findIndex((l) => chave(l) === chave(linha));
          if (i >= 0) orders[i] = { ...orders[i], ...linha };
          else orders.push({ ...linha });
          return { data: null, error: null };
        },
      };
      return q;
    },
    rpc: async (nome: string) =>
      nome === "fn_decrypt_oauth"
        ? { data: "token-da-loja", error: null }
        : { data: null, error: { message: `rpc inesperada: ${nome}` } },
  };
}

function evento(
  payload: Record<string, unknown> = CORPO_DO_WEBHOOK,
  event_type = "nuvemshop.order_created",
): EventRow {
  return {
    id: "ev-5435",
    organization_id: "org-1",
    event_type,
    entity_kind: "nuvemshop_webhook",
    entity_id: null,
    payload,
    metadata: { external_id: "order/created:55:9001", store_id: "55" },
    consumed_by: [],
    attempts: 0,
    created_at: "2026-11-28T14:03:06.000Z",
  };
}

function responderApi(status: number, corpo: unknown) {
  const fetchFalso = vi.fn(async () => {
    if (status === 0) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(corpo), {
      status,
      headers: { "content-type": "application/json" },
    }) as unknown as globalThis.Response;
  });
  vi.stubGlobal("fetch", fetchFalso);
  return fetchFalso;
}

beforeEach(() => {
  orders = [];
  contacts = [];
  upserts = [];
  insertsDeContato = [];
  integracaoDaLoja = {
    id: "integracao-1",
    organization_id: "org-1",
    provider: "nuvemshop",
    status: "healthy",
    store_metadata: { store_id: "55" },
    oauth_access_token_encrypted: "cifrado",
  };
  vi.mocked(createAdminClient).mockReturnValue(clienteFalso() as never);
  responderApi(200, PEDIDO_DA_API);
});

describe("nuvemshop.order_created grava em orders", () => {
  it("o handler está declarado para os eventos de pedido e roda com a organização parada", () => {
    expect(nuvemshopOrderHandler.key).toBe(NUVEMSHOP_ORDER_CONSUMER_KEY);
    expect(nuvemshopOrderHandler.events).toEqual([
      "nuvemshop.order_created",
      "nuvemshop.order_paid",
      "nuvemshop.order_cancelled",
      "nuvemshop.order_updated",
    ]);
    expect(nuvemshopOrderHandler.events).toEqual([...EVENTOS_DO_PEDIDO]);
    expect(nuvemshopOrderHandler.naOrgParada).toBe("roda");
  });

  it("payload real do webhook ({store_id,event,id}): busca o pedido na API e grava com cliente e contato", async () => {
    contacts.push({
      id: "contato-9",
      organization_id: "org-1",
      source: "nuvemshop",
      source_metadata: { nuvemshop_customer_id: "412" },
    });
    const fetchFalso = responderApi(200, PEDIDO_DA_API);

    const r = await processNuvemshopOrderCreated(evento());

    // A busca é pelo id do WEBHOOK, na loja da organização.
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFalso.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("/55/orders/9001");
    expect((init.headers as Record<string, string>).Authentication).toBe("bearer token-da-loja");

    expect(r).toEqual({
      consumer_key: NUVEMSHOP_ORDER_CONSUMER_KEY,
      status: "ok",
      detail: "pedido_gravado",
    });
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      organization_id: "org-1",
      external_id: "9001",
      external_provider: "nuvemshop",
      // O que a API respondeu, não o corpo do webhook.
      customer_external_id: "412",
      contact_id: "contato-9",
      status: "paid",
      total_cents: 25990,
      currency: "BRL",
      payment_method: "Mercado Pago",
      fulfillment_status: "unpacked",
      ordered_at: "2026-11-28T14:03:05.000Z",
      updated_at_remote: "2026-11-28T14:05:00.000Z",
    });
    expect((orders[0]?.payload as Record<string, unknown>)?.total).toBe("259.90");
    expect(upserts[0]?.opcoes.onConflict).toBe(
      "organization_id,external_provider,external_id",
    );
    expect(insertsDeContato).toHaveLength(0);
  });

  it("payload guarda só campos do pedido: nenhum dado pessoal do cliente", async () => {
    await processNuvemshopOrderCreated(evento());

    const payload = orders[0]?.payload as Record<string, unknown>;
    expect(payload).toEqual({
      id: 9001,
      status: "open",
      payment_status: "paid",
      shipping_status: "unpacked",
      total: "259.90",
      currency: "BRL",
      gateway_name: "Mercado Pago",
      created_at: "2026-11-28T14:03:05+0000",
      updated_at: "2026-11-28T14:05:00+0000",
    });
    const texto = JSON.stringify(payload).toLowerCase();
    for (const pessoal of ["cliente@exemplo.com", "99999", "maria", "12345678909", "flores"]) {
      expect(texto).not.toContain(pessoal);
    }
  });

  it("sem contato correspondente: contact_id fica NULO e nenhum contato é criado", async () => {
    // Nenhum contato na organização: nem por id da loja, nem por e-mail, nem
    // por telefone.
    const r = await processNuvemshopOrderCreated(evento());

    expect(r.status).toBe("ok");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.contact_id).toBeNull();
    // O vínculo por cliente da loja continua gravado — é o que a LGPD usa.
    expect(orders[0]?.customer_external_id).toBe("412");
    expect(insertsDeContato).toHaveLength(0);
  });

  it("acha o contato pelo e-mail quando o id da loja não bate", async () => {
    contacts.push({
      id: "contato-por-email",
      organization_id: "org-1",
      source: "manual",
      source_metadata: {},
      email_normalized: "cliente@exemplo.com",
    });

    await processNuvemshopOrderCreated(evento());

    expect(orders[0]?.contact_id).toBe("contato-por-email");
  });

  it("acha o contato pelo telefone em E.164 quando não há id nem e-mail", async () => {
    contacts.push({
      id: "contato-por-telefone",
      organization_id: "org-1",
      source: "whatsapp",
      source_metadata: {},
      phone_number: "+5511999998888",
    });

    await processNuvemshopOrderCreated(evento());

    expect(orders[0]?.contact_id).toBe("contato-por-telefone");
  });

  it("a API falha (429): devolve erro e NÃO consome o evento", async () => {
    responderApi(429, { code: "rate_limited", description: "too many requests" });

    const r = await processNuvemshopOrderCreated(evento());

    // `error` é o contrato do dreno: não entra em `consumed_by`, conta a
    // tentativa e reagenda com backoff.
    expect(r.status).toBe("error");
    expect(r.detail).toContain("busca_do_pedido_falhou");
    expect(r.detail).toContain("429");
    expect(orders).toHaveLength(0);
    expect(upserts).toHaveLength(0);
  });

  it("a rede cai antes da resposta: também é erro, nunca sucesso", async () => {
    responderApi(0, null);

    const r = await processNuvemshopOrderCreated(evento());

    expect(r.status).toBe("error");
    expect(r.detail).toContain("network_error");
    expect(orders).toHaveLength(0);
  });

  it("loja sem credencial saudável: erro, sem gravar pedido de mentira", async () => {
    integracaoDaLoja = null;

    const r = await processNuvemshopOrderCreated(evento());

    expect(r.status).toBe("error");
    expect(r.detail).toBe("loja_sem_credencial");
    expect(orders).toHaveLength(0);
  });

  it("duas entregas do MESMO pedido = uma linha só (idempotente)", async () => {
    await processNuvemshopOrderCreated(evento());
    const segunda = await processNuvemshopOrderCreated(evento());

    expect(segunda.status).toBe("ok");
    expect(segunda.detail).toBe("pedido_atualizado");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.external_id).toBe("9001");
  });

  it("entrega atrasada de created não rebaixa pedido pago nem solta o contato", async () => {
    orders.push({
      id: "pedido-1",
      organization_id: "org-1",
      external_provider: "nuvemshop",
      external_id: "9001",
      contact_id: "contato-9",
      status: "delivered",
    });

    const r = await processNuvemshopOrderCreated(evento());

    expect(r.status).toBe("ok");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.status).toBe("delivered");
    expect(orders[0]?.contact_id).toBe("contato-9");
  });

  it("evento sem id do pedido não chama a API nem grava linha órfã", async () => {
    const fetchFalso = responderApi(200, PEDIDO_DA_API);

    const r = await processNuvemshopOrderCreated(evento({ store_id: 55, event: "order/created" }));

    expect(r).toEqual({
      consumer_key: NUVEMSHOP_ORDER_CONSUMER_KEY,
      status: "skipped",
      detail: "pedido_sem_id_externo",
    });
    expect(fetchFalso).not.toHaveBeenCalled();
    expect(orders).toHaveLength(0);
  });

  it("order/paid e os demais assinados são consumidos pelo mesmo handler", async () => {
    const r = await processNuvemshopOrderCreated(evento(CORPO_DO_WEBHOOK, "nuvemshop.order_paid"));

    expect(r.status).toBe("ok");
    expect(orders).toHaveLength(1);
    expect(orders[0]?.status).toBe("paid");
  });
});

describe("limite de requisições da loja", () => {
  it("2 req/s por loja: o intervalo é 500 ms contados do fim da chamada", () => {
    expect(esperaAteVez(null, 1_000)).toBe(0);
    expect(esperaAteVez(1_000, 1_000)).toBe(500);
    expect(esperaAteVez(1_000, 1_200)).toBe(300);
    expect(esperaAteVez(1_000, 1_900)).toBe(0);
  });

  it("duas chamadas da mesma loja não se sobrepõem e respeitam o intervalo", async () => {
    const esperas: number[] = [];
    const ordem: string[] = [];
    const loja = "loja-do-teste-de-limite";

    const chamada = (nome: string) =>
      comLimiteDaLoja(
        loja,
        async () => {
          ordem.push(`inicio:${nome}`);
          ordem.push(`fim:${nome}`);
        },
        async (ms) => {
          esperas.push(ms);
        },
      );

    await Promise.all([chamada("a"), chamada("b")]);

    // A segunda esperou a primeira terminar e o intervalo mínimo.
    expect(ordem).toEqual(["inicio:a", "fim:a", "inicio:b", "fim:b"]);
    expect(esperas).toHaveLength(1);
    // 500 ms do fim de "a" até o início de "b" (menos o que o relógio andou).
    expect(esperas[0]).toBeGreaterThan(480);
    expect(esperas[0]).toBeLessThanOrEqual(500);
  });
});
