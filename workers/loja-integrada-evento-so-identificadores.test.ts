// @vitest-environment node
/**
 * O EVENTO DO PEDIDO LEVA SÓ IDENTIFICADORES; O CORPO VEM DA FONTE.
 *
 * O `event_log` é o livro-razão de idempotência dos gatilhos de tempo e não é
 * podado (`app/api/v1/cron/data-retention/route.ts`, comentário da poda da
 * telemetria). O corpo do aviso da Loja Integrada já mora numa tabela COM
 * retenção, `webhook_events_log` (`lib/channels/retencao-do-arquivo.ts`), e o
 * pedido traduzido mora em `orders`. O evento aponta para a linha do aviso; o
 * consumidor lê o corpo de lá.
 *
 * Este arquivo prende, do webhook ao `orders`:
 *   1. o payload emitido tem só `webhook_event_log_id` e `pedido_id`;
 *   2. o worker acha o corpo pela linha do aviso, filtrando a organização, e
 *      grava o pedido como antes;
 *   3. sem a linha do aviso não há evento (500, a loja reenvia);
 *   4. corpo já esvaziado pela retenção = erro PERMANENTE (o dreno marca o
 *      evento `dead` na hora e abre `event_dead` na Central), nunca pedido
 *      vazio nem silêncio;
 *   5. a resposta 500 não leva a mensagem do banco; o detalhe vai para o log.
 *
 * SABOTAGEM: voltar `p_payload: pedido` na rota reprova o caso 1; tirar o
 * `.eq("organization_id", …)` da leitura do worker reprova o caso 2b.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  avisos: [] as Array<Record<string, unknown>>,
  pedidos: [] as Array<Record<string, unknown>>,
  emissoes: [] as Array<Record<string, unknown>>,
  falhaDoAviso: null as string | null,
  logs: [] as Array<{ msg: string; dados: unknown }>,
  falhaDaBusca: null as string | null,
}));

function consulta(linhas: () => Linha[], extra: Linha = {}) {
  const filtros: Array<[string, unknown]> = [];
  const q = {
    select: () => q,
    eq(coluna: string, valor: unknown) {
      filtros.push([coluna, valor]);
      return q;
    },
    maybeSingle: async () => ({
      data: linhas().find((l) => filtros.every(([c, v]) => l[c] === v)) ?? null,
      error: null,
    }),
    ...extra,
  };
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela === "tenant_integrations") {
        const integracao = {
          id: "integracao-1",
          organization_id: "org-1",
          webhook_secret_encrypted: "cifrado",
        };
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () =>
            h.falhaDaBusca
              ? { data: null, error: { message: h.falhaDaBusca } }
              : { data: integracao, error: null },
        };
        return q;
      }
      if (tabela === "webhook_events_log") {
        return consulta(() => h.avisos, {
          insert(linha: Linha) {
            const id = `aviso-${h.avisos.length + 1}`;
            if (!h.falhaDoAviso) h.avisos.push({ ...linha, id });
            const resultado = h.falhaDoAviso
              ? { data: null, error: { message: h.falhaDoAviso } }
              : { data: { id }, error: null };
            const fim = { select: () => fim, single: async () => resultado };
            return fim;
          },
        });
      }
      if (tabela === "orders") {
        return consulta(() => h.pedidos, {
          upsert: async (linha: Linha) => {
            h.pedidos.push({ ...linha });
            return { data: null, error: null };
          },
        });
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: async (nome: string, args: Linha) => {
      if (nome === "fn_decrypt_oauth") return { data: "segredo-0001", error: null };
      if (nome === "emit_event") h.emissoes.push(args);
      return { data: null, error: null };
    },
  }),
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/logger")>();
  return {
    ...original,
    logger: {
      ...original.logger,
      error: (msg: string, dados?: unknown) => h.logs.push({ msg, dados }),
    },
  };
});
vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return { ...original, moduloLigado: vi.fn(async () => true) };
});
vi.mock("@/lib/channels/contato-por-telefone", () => ({
  encontrarContatoPorTelefoneComAnonimizacao: vi.fn(async () => null),
}));

import type { EventRow } from "@/lib/event-log/dispatcher";
import { POST } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";
import { processLojaIntegradaOrderCreated } from "@/workers/loja-integrada-order-worker";

const PESSOAIS = ["Maria Prova", "maria.prova@exemplo.com.br", "11987654321", "Rua da Prova"];

const PEDIDO = {
  id: 9001,
  valor_total: 259.9,
  cliente: {
    id: 412,
    nome: "Maria Prova",
    email: "maria.prova@exemplo.com.br",
    telefone_celular: "11987654321",
  },
  endereco_entrega: { logradouro: "Rua da Prova", numero: "42" },
  situacao: { codigo: "pedido_pago", aprovado: true },
};

function requisicao(): NextRequest {
  return new NextRequest("http://localhost/api/v1/webhooks/loja-integrada/pedido-criado", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-loja-integrada-token": "segredo-0001",
      "x-loja-integrada-loja": "12345",
    },
    body: JSON.stringify(PEDIDO),
  });
}

const CTX = { params: Promise.resolve({ event: "pedido-criado" }) };

function eventoEmitido(organizacao = "org-1"): EventRow {
  const emitido = h.emissoes[0] as { p_event_type: string; p_payload: Linha };
  return {
    id: "ev-1",
    organization_id: organizacao,
    event_type: emitido.p_event_type,
    entity_kind: "loja_integrada_webhook",
    entity_id: null,
    payload: emitido.p_payload,
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-12-18T12:00:00.000Z",
  };
}

beforeEach(() => {
  h.avisos = [];
  h.pedidos = [];
  h.emissoes = [];
  h.falhaDoAviso = null;
  h.logs = [];
  h.falhaDaBusca = null;
});

const SEM_CORPO = { status: "error", permanent: true, detail: "aviso_sem_corpo" };

describe("evento da Loja Integrada leva só identificadores", () => {
  it("1. o payload emitido aponta para a linha do aviso e nada mais", async () => {
    const resposta = await POST(requisicao(), CTX);

    expect(resposta.status).toBe(200);
    expect(h.emissoes).toHaveLength(1);
    const payload = (h.emissoes[0] as { p_payload: Linha }).p_payload;
    expect(payload).toEqual({ webhook_event_log_id: "aviso-1", pedido_id: "9001" });
    const serializado = JSON.stringify(h.emissoes[0]);
    for (const dado of PESSOAIS) expect(serializado).not.toContain(dado);
  });

  it("2. o worker lê o corpo da linha do aviso e grava o pedido inteiro", async () => {
    await POST(requisicao(), CTX);

    const r = await processLojaIntegradaOrderCreated(eventoEmitido());

    expect(r).toMatchObject({ status: "ok", detail: "pedido_gravado" });
    expect(h.pedidos).toHaveLength(1);
    expect(h.pedidos[0]).toMatchObject({
      organization_id: "org-1",
      external_id: "loja_integrada:9001",
      customer_external_id: "412",
      status: "paid",
      total_cents: 25990,
    });
    const gravado = h.pedidos[0]?.payload as Linha;
    expect(gravado.customer).toMatchObject({ nome: "Maria Prova" });
    expect(gravado.shipping_address).toMatchObject({ logradouro: "Rua da Prova" });
  });

  it("2b. a linha do aviso de OUTRA organização não serve", async () => {
    await POST(requisicao(), CTX);

    const r = await processLojaIntegradaOrderCreated(eventoEmitido("org-2"));

    expect(r).toMatchObject(SEM_CORPO);
    expect(h.pedidos).toHaveLength(0);
  });

  it("3. sem a linha do aviso não há evento: 500 para a loja reenviar", async () => {
    h.falhaDoAviso = "connection reset by peer at 10.0.0.7";

    const resposta = await POST(requisicao(), CTX);

    expect(resposta.status).toBe(500);
    expect(h.emissoes).toHaveLength(0);
    // 5. O corpo da resposta vai para a Loja Integrada: código canônico, sem o
    // texto do banco. O detalhe fica no log.
    const corpo = (await resposta.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("internal_error");
    expect(JSON.stringify(corpo)).not.toContain("10.0.0.7");
    expect(JSON.stringify(h.logs)).toContain("10.0.0.7");
  });

  it("3b. falha ao achar a integração, SEM assinatura válida: 500 sem o texto do banco", async () => {
    // Esta falha acontece ANTES da conferência do segredo: quem responde aqui
    // pode ser qualquer um na internet.
    h.falhaDaBusca = "relation tenant_integrations: permission denied at 10.0.0.9";
    const semToken = new NextRequest("http://localhost/api/v1/webhooks/loja-integrada/pedido-criado", {
      method: "POST",
      headers: { "content-type": "application/json", "x-loja-integrada-loja": "12345" },
      body: JSON.stringify(PEDIDO),
    });

    const resposta = await POST(semToken, CTX);

    expect(resposta.status).toBe(500);
    const corpo = (await resposta.json()) as { error: { code: string } };
    expect(corpo.error.code).toBe("internal_error");
    expect(JSON.stringify(corpo)).not.toContain("10.0.0.9");
    expect(JSON.stringify(corpo)).not.toContain("permission denied");
    expect(JSON.stringify(h.logs)).toContain("10.0.0.9");
  });

  it("4. corpo já esvaziado pela retenção: erro permanente (vira aviso na Central), nunca pedido vazio", async () => {
    await POST(requisicao(), CTX);
    h.avisos[0]!.payload_parsed = null;

    const r = await processLojaIntegradaOrderCreated(eventoEmitido());

    expect(r).toMatchObject(SEM_CORPO);
    expect(h.pedidos).toHaveLength(0);
  });
});
