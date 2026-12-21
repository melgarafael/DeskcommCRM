/**
 * O PEDIDO LGPD DE CLIENTE DA NUVEMSHOP ALCANÇA A ORGANIZAÇÃO QUE TINHA A LOJA
 * E AINDA GUARDA PEDIDOS DO TITULAR (#6680).
 *
 * Duas organizações já tiveram a loja: uma guarda pedidos com
 * `customer_external_id` igual ao `customer.id` da loja, a outra não tem pegada
 * nenhuma. O aviso chega à organização que tem a loja hoje; o pedido derivado
 * nasce SÓ na primeira, com payload mínimo (id do cliente na loja) — nunca
 * e-mail, telefone, documento ou o id do pedido de origem — e ponteiro próprio,
 * para a reentrega não duplicar mesmo se o ponteiro principal for reaberto.
 * Nasce sem sinal ao worker: só executa quando uma pessoa o aprova. O contato
 * vem dos pedidos da própria organização antiga (um só; senão nulo).
 */
import { createHmac } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  argumentos,
  bancoFalso,
  filtros,
  operacao,
  valorDoFiltro,
  type BancoFalso,
  type Cadeia,
  type Resposta,
} from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  banco: undefined as unknown as BancoFalso,
  auditoria: vi.fn(),
  criarPedido: vi.fn(),
  acharContato: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/lgpd/repository", () => ({
  createLgpdRequest: h.criarPedido,
  findContactByExternalId: h.acharContato,
}));
vi.mock("@/lib/audit", () => ({ audit: h.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { POST as postRedact } from "./customer-redact/route";
import { POST as postDataRequest } from "./customer-data-request/route";

const ORG_ATUAL = "cccccccc-0000-4000-8000-000000000010";
const ORG_COM_PEGADA = "cccccccc-0000-4000-8000-000000000011";
const ORG_SEM_PEGADA = "cccccccc-0000-4000-8000-000000000012";
const SEGUNDO = "segredo-do-webhook-nuvemshop-6680";
const LOJA = 668;
const TITULAR = {
  id: 456,
  email: "titular@daloja.com.br",
  phone: "+55 (11) 98888-7777",
  identification: "123.456.789-09",
};

interface Ponteiro {
  id: string;
  status: string;
  processed_at: string | null;
  received_at: string | null;
}

interface Mundo {
  /** O índice único recusa todo insert novo de ponteiro. */
  duplicado: boolean;
  /** Linha que a releitura do 23505 devolve por organização. */
  existentes: Record<string, Ponteiro>;
  claimVence: boolean;
}

let m: Mundo;
/** Os `contact_id` dos pedidos do titular na organização com pegada. */
let contatosDosPedidos: Array<string | null>;
let sequencia = 0;

const recente = (ms = 60 * 60 * 1000) => new Date(Date.now() - ms).toISOString();

function responder(c: Cadeia): Resposta {
  if (c.tabela === "webhook_events_log") {
    const op = operacao(c);
    if (op === "insert") {
      if (m.duplicado) return { error: { code: "23505", message: "duplicate key" } };
      const linha = argumentos(c, "insert")?.[0] as { organization_id?: string } | undefined;
      return { data: { id: `linha-${linha?.organization_id ?? "x"}` } };
    }
    if (op === "select") {
      const org = valorDoFiltro(c, "eq", "organization_id") as string;
      return { data: m.existentes[org] ?? null };
    }
    if (op === "update") {
      if (argumentos(c, "update")?.[1] !== undefined) return { count: m.claimVence ? 1 : 0 };
      return { data: null };
    }
    return { data: null };
  }
  if (c.tabela === "tenant_integrations") {
    return {
      data: { id: "int-1", organization_id: ORG_ATUAL, webhook_secret_encrypted: "cript" },
    };
  }
  if (c.tabela === "api_audit_log") {
    // As duas organizações que já tiveram a loja (a atual não entra: a loja
    // está nela hoje e ela recebe o pedido de origem).
    return {
      data: [{ organization_id: ORG_COM_PEGADA }, { organization_id: ORG_SEM_PEGADA }],
    };
  }
  if (c.tabela === "orders") {
    const org = valorDoFiltro(c, "eq", "organization_id");
    const cliente = valorDoFiltro(c, "eq", "customer_external_id");
    const temPedido = org === ORG_COM_PEGADA && cliente === String(TITULAR.id);
    return { data: temPedido ? contatosDosPedidos.map((contact_id) => ({ contact_id })) : [] };
  }
  return {};
}

const corpoRedact = (eventoId: string) =>
  JSON.stringify({
    store_id: LOJA,
    event_id: eventoId,
    customer: TITULAR,
    orders_to_redact: [213, 3415],
  });

const corpoDataRequest = (eventoId: string) =>
  JSON.stringify({
    store_id: LOJA,
    event_id: eventoId,
    customer: TITULAR,
    orders_requested: [213, 3415],
  });

const assinado = (rota: string, corpoTexto: string) =>
  new NextRequest(`http://localhost/api/v1/webhooks/nuvemshop/${rota}`, {
    method: "POST",
    body: corpoTexto,
    headers: {
      "x-linkedstore-hmac-sha256": createHmac("sha256", SEGUNDO)
        .update(corpoTexto)
        .digest("hex"),
    },
  });

const daTabela = (tabela: string, op: string) =>
  h.banco.cadeias.filter((c) => c.tabela === tabela && operacao(c) === op);
const chamadas = () =>
  h.criarPedido.mock.calls.map(([arg]) => arg as Record<string, unknown>);
const insertsDePonteiro = () =>
  daTabela("webhook_events_log", "insert").map(
    (c) => argumentos(c, "insert")?.[0] as Record<string, unknown>,
  );
const emits = () => h.banco.rpcs.filter((r) => r.nome === "emit_event");

beforeEach(() => {
  vi.clearAllMocks();
  sequencia = 0;
  m = { duplicado: false, existentes: {}, claimVence: true };
  contatosDosPedidos = ["contato-antigo", "contato-antigo", null];
  h.criarPedido.mockImplementation(async () => {
    sequencia += 1;
    return { id: `req-${sequencia}`, due_at: "2027-01-30" };
  });
  h.acharContato.mockResolvedValue(null);
  h.banco = bancoFalso(responder, (nome) =>
    nome === "fn_decrypt_oauth" ? { data: SEGUNDO } : { data: "ev-1" },
  );
});

describe("pedido LGPD derivado para a organização anterior com pegada do cliente", () => {
  it("⭐ customers/redact: nasce só na organização com pedido do cliente, sem PII, e a organização sem pegada não recebe nada", async () => {
    const res = await postRedact(assinado("customer-redact", corpoRedact("evt-6680")));
    expect(res.status).toBe(200);

    const pedidos = chamadas();
    expect(pedidos).toHaveLength(2);
    const principal = pedidos.find((p) => p.organizationId === ORG_ATUAL)!;
    const derivado = pedidos.find((p) => p.organizationId === ORG_COM_PEGADA);
    expect(principal).toMatchObject({ requestType: "redact" });
    expect(derivado).toBeDefined();
    expect(pedidos.filter((p) => p.organizationId === ORG_SEM_PEGADA)).toEqual([]);

    expect(derivado).toMatchObject({
      organizationId: ORG_COM_PEGADA,
      requestType: "redact",
      source: "nuvemshop",
      externalCustomerId: String(TITULAR.id),
      // O contato que os pedidos da PRÓPRIA organização antiga apontam.
      contactId: "contato-antigo",
    });
    // Só o id do cliente na loja: nem o id do pedido de origem cruza.
    expect(derivado!.payload).toEqual({ customer: { id: String(TITULAR.id) } });

    // Nenhum dado pessoal no payload derivado.
    const texto = JSON.stringify(derivado!.payload);
    for (const dado of [TITULAR.email, "98888", TITULAR.identification, "123.456"]) {
      expect(texto).not.toContain(dado);
    }

    // O ponteiro derivado é próprio: linha na organização antiga, chave com
    // sufixo, e nada de headers/corpo original do aviso (que trazem o titular).
    const ponteiros = insertsDePonteiro();
    const derivadoPonteiro = ponteiros.find((p) => p.organization_id === ORG_COM_PEGADA);
    expect(derivadoPonteiro).toMatchObject({
      organization_id: ORG_COM_PEGADA,
      provider: "nuvemshop",
      event_type: "customer/redact",
    });
    expect(String(derivadoPonteiro!.external_id)).toBe("evt-6680:derivado");
    expect(ponteiros.filter((p) => p.organization_id === ORG_SEM_PEGADA)).toEqual([]);
    const textoPonteiro = JSON.stringify(derivadoPonteiro);
    for (const dado of [TITULAR.email, "98888", TITULAR.identification]) {
      expect(textoPonteiro).not.toContain(dado);
    }

    expect(textoPonteiro).not.toContain("req-1");

    // Só o pedido principal sinaliza o worker: o derivado espera aprovação.
    expect(emits().map((e) => e.args.p_organization_id)).toEqual([ORG_ATUAL]);

    // A auditoria do destino não leva o id do pedido de origem, a da origem
    // não leva os ids dos derivados; a correlação fica na plataforma.
    const auditorias = h.auditoria.mock.calls.map(([a]) => a as Record<string, unknown>);
    const doDestino = auditorias.filter((a) => a.organizationId === ORG_COM_PEGADA);
    expect(doDestino.map((a) => a.action)).toEqual(["lgpd.redact_received"]);
    expect(JSON.stringify(doDestino)).not.toContain("req-1");
    expect(JSON.stringify(auditorias.filter((a) => a.organizationId === ORG_ATUAL))).not.toContain("req-2");
    const correlacao = auditorias.find((a) => a.action === "lgpd.derived_requests_created");
    expect(correlacao).toMatchObject({
      resourceId: "req-1",
      metadata: expect.objectContaining({ pedidos_derivados: ["req-2"] }),
    });
    expect(correlacao?.organizationId ?? null).toBeNull();
  });

  it("pedidos do titular na organização antiga ligados a mais de um contato: o derivado nasce sem contato", async () => {
    contatosDosPedidos = ["contato-a", "contato-b"];
    await postRedact(assinado("customer-redact", corpoRedact("evt-6680-dois")));
    const derivado = chamadas().find((p) => p.organizationId === ORG_COM_PEGADA);
    expect(derivado).toMatchObject({ contactId: null });
  });

  it("⭐ reentrega com o ponteiro principal reaberto não duplica o derivado: o ponteiro dele está `processed` na janela", async () => {
    await postRedact(assinado("customer-redact", corpoRedact("evt-6680")));
    expect(chamadas()).toHaveLength(2);

    // Reentrega: o ponteiro principal ficou `error` (a entrega anterior falhou
    // ao fechar) e reabre o ciclo; o ponteiro derivado já está `processed`
    // dentro da janela de 72h e responde idempotente.
    m.duplicado = true;
    m.existentes = {
      [ORG_ATUAL]: {
        id: "linha-principal",
        status: "error",
        processed_at: recente(1000),
        received_at: null,
      },
      [ORG_COM_PEGADA]: {
        id: "linha-derivada",
        status: "processed",
        processed_at: recente(),
        received_at: recente(),
      },
    };

    const res = await postRedact(assinado("customer-redact", corpoRedact("evt-6680")));
    expect(res.status).toBe(200);

    const derivados = chamadas().filter((p) => p.organizationId === ORG_COM_PEGADA);
    expect(derivados).toHaveLength(1);
    // O principal refaz (o ciclo dele foi reaberto); o derivado não.
    expect(chamadas().filter((p) => p.organizationId === ORG_ATUAL)).toHaveLength(2);
  });

  it("⭐ customers/data_request: o derivado também nasce só com ids na organização com pegada e sem PII", async () => {
    const res = await postDataRequest(
      assinado("customer-data-request", corpoDataRequest("evt-6680-data")),
    );
    expect(res.status).toBe(200);

    const pedidos = chamadas();
    expect(pedidos).toHaveLength(2);
    const principal = pedidos.find((p) => p.organizationId === ORG_ATUAL)!;
    const derivado = pedidos.find((p) => p.organizationId === ORG_COM_PEGADA);
    expect(principal).toMatchObject({ requestType: "data_request" });
    expect(derivado).toBeDefined();
    expect(pedidos.filter((p) => p.organizationId === ORG_SEM_PEGADA)).toEqual([]);

    expect(derivado).toMatchObject({
      organizationId: ORG_COM_PEGADA,
      requestType: "data_request",
      externalCustomerId: String(TITULAR.id),
      contactId: "contato-antigo",
    });
    expect(derivado!.payload).toEqual({ customer: { id: String(TITULAR.id) } });
    const texto = JSON.stringify(derivado!.payload);
    for (const dado of [TITULAR.email, "98888", TITULAR.identification]) {
      expect(texto).not.toContain(dado);
    }

    const derivadoPonteiro = insertsDePonteiro().find(
      (p) => p.organization_id === ORG_COM_PEGADA,
    );
    expect(derivadoPonteiro).toMatchObject({
      organization_id: ORG_COM_PEGADA,
      event_type: "customer/data_request",
    });
    expect(String(derivadoPonteiro!.external_id)).toBe("evt-6680-data:derivado");
    // O data_request não emite sinal na criação (a aprovação é que emite).
    expect(emits()).toEqual([]);
  });

  it("organização da auditoria sem pedido do cliente é filtrada pela pegada (não só pela auditoria)", async () => {
    const res = await postRedact(assinado("customer-redact", corpoRedact("evt-6680-pe")));
    expect(res.status).toBe(200);

    // A leitura de orders filtra pela organização e pelo cliente; a que não
    // tem o pedido não chega a criar pedido nem ponteiro.
    const leituras = daTabela("orders", "select");
    expect(
      leituras.some((c) => valorDoFiltro(c, "eq", "organization_id") === ORG_SEM_PEGADA),
    ).toBe(true);
    expect(
      leituras.every(
        (c) =>
          valorDoFiltro(c, "eq", "external_provider") === "nuvemshop" &&
          valorDoFiltro(c, "eq", "customer_external_id") === String(TITULAR.id),
      ),
    ).toBe(true);
    expect(insertsDePonteiro().filter((p) => p.organization_id === ORG_SEM_PEGADA)).toEqual([]);
  });
});

describe("a leitura da auditoria da loja é a da liberação para outra organização", () => {
  it("filtra a ação auditada pelo número da loja e exclui a organização atual pela coluna do tenant", async () => {
    await postRedact(assinado("customer-redact", corpoRedact("evt-6680-aud")));

    const auditorias = daTabela("api_audit_log", "select");
    expect(auditorias).toHaveLength(1);
    expect(filtros(auditorias[0]!)).toEqual(
      expect.arrayContaining([
        ["eq", "action", "nuvemshop.store_released_to_other_org"],
        ["eq", "metadata->>store_id", String(LOJA)],
        ["eq", "bypassed_rls", true],
        ["neq", "organization_id", ORG_ATUAL],
      ]),
    );
  });
});
