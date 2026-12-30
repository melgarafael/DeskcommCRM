// @vitest-environment node
/**
 * O Reenviar é a MESMA entrega do disparo original (#1529) — provado pelas
 * portas reais: o motor (`runAutomationForEvent`) e o POST da rota
 * `automation-rules/runs/[runId]/resend`, falando com um receptor HTTP de
 * verdade. Só o banco é falso (um Supabase em memória que entende o recorte
 * de consultas que os dois caminhos fazem).
 *
 * O que cada caso segura:
 *  1. o motor passa a posição da ação na lista INTEIRA de `rule.actions`: o
 *     webhook que é a SEGUNDA ação da regra sai com o id da posição 1;
 *  2. o Reenviar recalcula o MESMO id (tirando a posição antes de filtrar só os
 *     webhooks), continua o Attempt de onde o original parou e aponta o run
 *     novo para o clicado em `detail.resent_from_run_id`;
 *  3. um segundo Reenviar conta as tentativas de TODOS os runs do par
 *     (regra, evento), não só as do run clicado — o Attempt não repete;
 *  4. ação removida entre o disparo e o Reenviar: a que herda a posição sai
 *     com um id NOVO, nunca com o da ação removida (que o receptor já
 *     processou e descartaria como duplicata).
 *
 * Mora em tests/unit (e não ao lado da rota) para não abrir mais uma linha na
 * catraca de marca: os nomes dos cabeçalhos aparecem aqui por extenso.
 */
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  audit: vi.fn(),
  criarClientDeSessao: vi.fn(),
  criarClientAdmin: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: deps.criarClientDeSessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.criarClientAdmin }));
// O receptor escuta em 127.0.0.1, que os guardas anti-SSRF recusam — e devem.
// Aqui eles não são o assunto; os testes deles moram em outro lugar.
vi.mock("@/lib/automation/outbound-url", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertSafeOutboundUrl: () => undefined,
}));
vi.mock("@/lib/automation/outbound-ip", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertDestinoResolvidoSeguro: async () => undefined,
}));

import "@/lib/automation/actions/call-webhook";
import { idDaEntrega } from "@/lib/automation/actions/call-webhook";
import { runAutomationForEvent } from "@/lib/automation/engine";
import { POST } from "@/app/api/v1/automation-rules/runs/[runId]/resend/route";
import type { EventRow } from "@/lib/event-log/dispatcher";

const ORG = "11111111-1111-4111-8111-111111111111";
const EU = "22222222-2222-4222-8222-222222222222";
const REGRA = "33333333-3333-4333-8333-333333333333";
const EVENTO = "44444444-4444-4444-8444-444444444444";

type Linha = Record<string, unknown>;

/**
 * Supabase em memória: `from(tabela)` filtra por `.eq`, `insert` grava e
 * devolve a linha com id, e o construtor é "thenable" como o de verdade.
 */
function bancoFalso(tabelas: Record<string, Linha[]>): SupabaseClient {
  const cliente = {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      let inserida: Linha | null = null;
      const linhas = (): Linha[] =>
        inserida
          ? [inserida]
          : (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => l[c] === v));
      const consulta = {
        select: () => consulta,
        order: () => consulta,
        // #6184: o desfecho procura a espera do par com o mesmo recorte de data.
        gte: () => consulta,
        limit: () => consulta,
        update: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return consulta;
        },
        insert: (payload: Linha) => {
          inserida = { id: randomUUID(), ...payload };
          (tabelas[tabela] ??= []).push(inserida);
          return consulta;
        },
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        single: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
          Promise.resolve({ data: linhas(), error: null }).then(ok, erro),
      };
      return consulta;
    },
  };
  return cliente as unknown as SupabaseClient;
}

type Recebida = Record<string, string | string[] | undefined>;
const recebidas: Recebida[] = [];
const corpos: Array<{
  event: string;
  occurred_at: string;
  happened_at: string;
  delivery_id: string;
  data: Record<string, unknown>;
}> = [];
const corposCrus: string[] = [];
let url = "";
let fecharReceptor: () => Promise<void> = async () => undefined;

beforeAll(async () => {
  const server = createServer((req, res) => {
    const pedacos: Buffer[] = [];
    req.on("data", (c: Buffer) => pedacos.push(c));
    req.on("end", () => {
      recebidas.push(req.headers);
      const cru = Buffer.concat(pedacos).toString("utf8");
      corposCrus.push(cru);
      corpos.push(JSON.parse(cru));
      res.writeHead(200);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  url = `http://127.0.0.1:${port}/hook`;
  fecharReceptor = () => new Promise((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
  await fecharReceptor();
});

beforeEach(() => {
  vi.clearAllMocks();
  recebidas.length = 0;
  corpos.length = 0;
  corposCrus.length = 0;
  deps.support.mockResolvedValue(null);
  deps.role.mockResolvedValue({ ok: true, user: { id: EU, idioma: "pt-BR" }, org: { orgId: ORG } });
});

function evento(): EventRow & Linha {
  return {
    id: EVENTO,
    organization_id: ORG,
    event_type: "lead.created",
    entity_kind: "crm_lead",
    entity_id: null,
    payload: {},
    metadata: {},
    consumed_by: [],
    attempts: 0,
    created_at: "2026-01-01T00:00:00.000Z",
  };
}

function reenviar(runId: string): Promise<Response> {
  return POST(
    new Request(`http://localhost/api/v1/automation-rules/runs/${runId}/resend`, {
      method: "POST",
    }) as unknown as NextRequest,
    { params: Promise.resolve({ runId }) },
  );
}

describe("webhook de saída: o Reenviar é a mesma entrega (#1529)", () => {
  it("motor → Reenviar → Reenviar: mesmo Delivery, Attempt 1, 2, 3 e o run novo aponta o original", async () => {
    const acoes = [
      { type: "acao_inexistente" },
      { type: "call_webhook", config: { url, secret: "s3cr3t" } },
    ];
    const tabelas: Record<string, Linha[]> = {
      automation_rules: [
        {
          id: REGRA,
          organization_id: ORG,
          trigger_event: "lead.created",
          is_active: true,
          name: "Regra de teste",
          conditions: [],
          // O webhook é a SEGUNDA ação: a posição dele é 1 na lista inteira e
          // 0 numa lista filtrada só de webhooks — é isso que o caso separa.
          actions: acoes,
        },
      ],
      event_log: [evento()],
      automation_rule_runs: [],
    };
    const banco = bancoFalso(tabelas);
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);

    const entrega = idDaEntrega(EVENTO, REGRA, 1, acoes);

    // 1. O disparo do motor.
    await runAutomationForEvent(banco, evento());
    expect(recebidas).toHaveLength(1);
    expect(recebidas[0]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[0]?.["x-webhook-attempt"]).toBe("1");
    const original = tabelas.automation_rule_runs?.[0];
    if (!original) throw new Error("o motor não gravou o run");
    const resultadoOriginal = (original.actions_result as Array<{ detail?: Linha }>)[1];
    expect(resultadoOriginal?.detail).toMatchObject({ delivery_id: entrega, attempt: 1 });

    // 2. O Reenviar do run original — meses depois do fato (created_at em 2026-01-01).
    const antesDoReenvio = Date.now();
    const primeiro = await reenviar(original.id as string);
    const depoisDoReenvio = Date.now();
    expect(primeiro.status).toBe(201);
    expect(recebidas).toHaveLength(2);
    expect(recebidas[1]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[1]?.["x-webhook-attempt"]).toBe("2");
    // `occurred_at` segue sendo a hora do ENVIO (contrato público); a do fato
    // vai em `happened_at` e é a mesma no disparo e no Reenviar.
    expect(corpos.map((c) => c.happened_at)).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"]);
    const reenviadoEm = Date.parse(corpos[1]?.occurred_at ?? "");
    expect(reenviadoEm).toBeGreaterThanOrEqual(antesDoReenvio);
    expect(reenviadoEm).toBeLessThanOrEqual(depoisDoReenvio);
    const reenviado = tabelas.automation_rule_runs?.[1];
    expect((reenviado?.actions_result as Array<{ detail?: Linha }>)[0]?.detail).toMatchObject({
      delivery_id: entrega,
      attempt: 2,
      resent_from_run_id: original.id,
    });

    // 3. De novo a partir do MESMO run original: conta os dois runs do par.
    const segundo = await reenviar(original.id as string);
    expect(segundo.status).toBe(201);
    expect(recebidas[2]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[2]?.["x-webhook-attempt"]).toBe("3");
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "automation.run_resent",
        metadata: expect.objectContaining({ original_run_id: original.id }),
      }),
    );
  });

  it("webhook escolhido por 'a IA decide': o segredo não abriu, e o Reenviar refaz a entrega sem perguntar à IA", async () => {
    const opcaoWebhook = { id: "avisar", rotulo: "Avisar o ERP", acao: { type: "call_webhook", config: { url, secret_enc: "00" } } };
    const acoes = [
      { type: "acao_inexistente" },
      {
        type: "ai_decide",
        config: {
          opcoes: [{ id: "nada", rotulo: "Etiquetar", acao: { type: "add_tag", config: { tags: ["x"] } } }, opcaoWebhook],
        },
      },
    ];
    const entrega = idDaEntrega(EVENTO, REGRA, 1, acoes);
    const escolha = { escolha: "avisar", rotulo: "Avisar o ERP", acao_alvo: "call_webhook" };
    const tabelas: Record<string, Linha[]> = {
      automation_rules: [{ id: REGRA, organization_id: ORG, name: "Regra", actions: acoes }],
      event_log: [evento()],
      automation_rule_runs: [
        {
          id: "run-original",
          organization_id: ORG,
          rule_id: REGRA,
          event_id: EVENTO,
          actions_result: [
            { type: "acao_inexistente", status: "failed", error: "unknown_action" },
            {
              type: "ai_decide",
              status: "failed",
              error: "segredo_ilegivel",
              detail: { ...escolha, delivery_id: entrega, attempt: 3, attempts: 3 },
            },
          ],
        },
      ],
    };
    const banco = Object.assign(bancoFalso(tabelas), { rpc: async () => ({ data: "s3cr3t", error: null }) });
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);

    expect((await reenviar("run-original")).status).toBe(201);
    expect(recebidas[0]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[0]?.["x-webhook-attempt"]).toBe("4");
    expect(Object.values(recebidas[0] ?? {}).some((v) => String(v).includes("v1="))).toBe(true);
    const novo = tabelas.automation_rule_runs?.[1];
    expect(novo?.actions_result).toEqual([
      expect.objectContaining({
        type: "ai_decide",
        status: "success",
        detail: expect.objectContaining({ ...escolha, attempt: 4, resent_from_run_id: "run-original" }),
      }),
    ]);

    // A partir do run do Reenviar, que só guarda os webhooks: a mesma entrega.
    expect((await reenviar(novo?.id as string)).status).toBe(201);
    expect(recebidas[1]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[1]?.["x-webhook-attempt"]).toBe("5");
  });

  it("'a IA decide' que escolheu outra ação não vira webhook no Reenviar", async () => {
    const acoes = [
      {
        type: "ai_decide",
        config: { opcoes: [{ id: "avisar", rotulo: "Avisar", acao: { type: "call_webhook", config: { url } } }] },
      },
    ];
    const banco = bancoFalso({
      automation_rules: [{ id: REGRA, organization_id: ORG, name: "Regra", actions: acoes }],
      event_log: [evento()],
      automation_rule_runs: [
        {
          id: "run-original",
          organization_id: ORG,
          rule_id: REGRA,
          event_id: EVENTO,
          actions_result: [{ type: "ai_decide", status: "success", detail: { escolha: "nada", acao_alvo: "add_tag" } }],
        },
      ],
    });
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);
    expect((await reenviar("run-original")).status).toBe(409);
    expect(recebidas).toHaveLength(0);
  });

  it("ação removida antes do Reenviar: a que herda a posição sai com id novo, não com o da removida", async () => {
    // Duas ações IGUAIS para a mesma URL — o pior caso: nem a config as separa.
    const webhook = { type: "call_webhook", config: { url } };
    const regra: Linha = {
      id: REGRA,
      organization_id: ORG,
      trigger_event: "lead.created",
      is_active: true,
      name: "Regra de teste",
      conditions: [],
      actions: [webhook, webhook],
    };
    const tabelas: Record<string, Linha[]> = {
      automation_rules: [regra],
      event_log: [evento()],
      automation_rule_runs: [],
    };
    const banco = bancoFalso(tabelas);
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);

    await runAutomationForEvent(banco, evento());
    const [daPrimeira, daSegunda] = recebidas.map((r) => r["x-webhook-delivery"]);
    expect(daPrimeira).toBeTypeOf("string");
    expect(daSegunda).toBeTypeOf("string");
    expect(daSegunda).not.toBe(daPrimeira);
    const original = tabelas.automation_rule_runs?.[0];
    if (!original) throw new Error("o motor não gravou o run");

    // O operador remove a primeira para reenviar só a segunda, que vira a posição 0.
    regra.actions = [webhook];
    const resposta = await reenviar(original.id as string);
    expect(resposta.status).toBe(201);
    const doReenvio = recebidas[2]?.["x-webhook-delivery"];
    expect(doReenvio).not.toBe(daPrimeira);
    expect(doReenvio).toBe(idDaEntrega(EVENTO, REGRA, 0, [webhook]));
  });

  it("evento cujo conteúdo já foi esvaziado pela retenção: 409 e nada sai com o mesmo Delivery", async () => {
    const acoes = [{ type: "call_webhook", config: { url } }];
    const tabelas: Record<string, Linha[]> = {
      automation_rules: [
        { id: REGRA, organization_id: ORG, trigger_event: "lead.created", is_active: true, name: "Regra de teste", conditions: [], actions: acoes },
      ],
      event_log: [evento()],
      automation_rule_runs: [],
    };
    const banco = bancoFalso(tabelas);
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);
    await runAutomationForEvent(banco, evento());
    const original = tabelas.automation_rule_runs?.[0];
    if (!original) throw new Error("o motor não gravou o run");
    // O que `fn_esvaziar_conteudo_de_eventos_processados` grava ao esvaziar.
    tabelas.event_log![0]!.metadata = { conteudo_esvaziado_em: "2026-01-15T04:40:00.000Z" };
    const antes = recebidas.length;

    const resposta = await reenviar(original.id as string);

    expect(resposta.status).toBe(409);
    expect(((await resposta.json()) as { error: { code: string } }).error.code).toBe("event_content_expired");
    expect(recebidas).toHaveLength(antes);
    expect(tabelas.automation_rule_runs).toHaveLength(1);
  });
});

/**
 * #5726 — o "pedido de restaurante impresso sozinho na cozinha".
 *
 * O evento de saída do negócio ganho (`lead.won`) passa a levar os itens do
 * pedido em `data.items` quando há venda ligada ao negócio (`sale_items` via
 * `crm_lead_links`). É o mesmo mecanismo de sempre: ação `call_webhook`, mesma
 * assinatura, mesmo `X-Deskcomm-Event`. O que um serviço local de impressão
 * consome está em `docs/integracao/webhooks-de-saida.md`.
 */
describe("webhook de saída do negócio ganho com os itens do pedido (#5726)", () => {
  const LEAD = "55555555-5555-4555-8555-555555555555";
  const VENDA = "66666666-6666-4666-8666-666666666666";
  const REGRA_GANHO = "77777777-7777-4777-8777-777777777777";
  const EVENTO_GANHO = "88888888-8888-4888-8888-888888888888";
  // Isolamento: as duas leituras de `itens-do-negocio.ts` filtram por
  // organização, e as linhas abaixo são o que reprova a retirada de qualquer
  // um dos dois filtros.
  const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
  const VENDA_DE_OUTRA_ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  /**
   * Vínculo de OUTRA organização para o mesmo negócio, apontando para outra
   * venda. Vem ANTES do vínculo certo: sem o filtro por organização, é ele que
   * a leitura pega.
   */
  function vinculoDeOutraOrganizacao(): Linha {
    return {
      id: "link-de-outra-org",
      organization_id: OUTRA_ORG,
      lead_id: LEAD,
      target_kind: "order",
      target_id: VENDA_DE_OUTRA_ORG,
      link_kind: "comanda_no_ganho",
    };
  }

  function vinculoDaComanda(): Linha {
    return {
      id: "link-1",
      organization_id: ORG,
      lead_id: LEAD,
      target_kind: "order",
      target_id: VENDA,
      link_kind: "comanda_no_ganho",
    };
  }

  /**
   * Item de OUTRA organização com o MESMO `sale_id`: sem o filtro por
   * organização na leitura de `sale_items`, ele entra na lista.
   */
  function itemDeOutraOrganizacao(): Linha {
    return {
      id: "item-de-outra-org",
      organization_id: OUTRA_ORG,
      sale_id: VENDA,
      description: "De outra empresa",
      quantity: 7,
      unit_price_cents: 100,
      discount_cents: 0,
      total_cents: 700,
      created_at: "2026-01-02T11:59:59.000Z",
    };
  }

  function eventoDeGanho(): EventRow & Linha {
    return {
      id: EVENTO_GANHO,
      organization_id: ORG,
      event_type: "lead.won",
      entity_kind: "lead",
      entity_id: LEAD,
      payload: { lead_id: LEAD, value_cents: 8400 },
      metadata: {},
      consumed_by: [],
      attempts: 0,
      created_at: "2026-01-02T12:00:00.000Z",
    };
  }

  function webhookDaCozinha() {
    return { type: "call_webhook", config: { url, secret: "s3cr3t" } };
  }

  function tabelasDoGanho(itens: Linha[]): Record<string, Linha[]> {
    return {
      organizations: [{ id: ORG, locale: "pt-BR", timezone: "America/Sao_Paulo" }],
      crm_leads: [
        {
          id: LEAD,
          organization_id: ORG,
          title: "Pedido 128",
          status: "won",
          pipeline_id: "funil-1",
          contact_id: EU,
          value_cents: 8400,
          currency: "BRL",
        },
      ],
      contacts: [{ id: EU, organization_id: ORG, name: "Fulano da Silva", phone_number: "+5511999999999" }],
      crm_lead_links: [vinculoDeOutraOrganizacao(), vinculoDaComanda()],
      sale_items: itens,
      automation_rules: [
        {
          id: REGRA_GANHO,
          organization_id: ORG,
          trigger_event: "lead.won",
          is_active: true,
          name: "Imprime na cozinha",
          conditions: [],
          actions: [webhookDaCozinha()],
        },
      ],
      event_log: [eventoDeGanho()],
      automation_rule_runs: [],
    };
  }

  it("leva data.items da venda ligada ao negócio, com assinatura e X-Deskcomm-Event", async () => {
    const banco = bancoFalso(
      tabelasDoGanho([
        itemDeOutraOrganizacao(),
        {
          id: "item-1",
          organization_id: ORG,
          sale_id: VENDA,
          description: "Pizza margherita",
          quantity: 2,
          unit_price_cents: 2600,
          discount_cents: 0,
          total_cents: 5200,
          attendant_user_id: EU,
          commission_percent: 10,
          created_at: "2026-01-02T12:00:00.000Z",
        },
        {
          id: "item-2",
          organization_id: ORG,
          sale_id: VENDA,
          description: "Refrigerante lata",
          quantity: 1,
          unit_price_cents: 800,
          discount_cents: 0,
          total_cents: 800,
          attendant_user_id: EU,
          commission_percent: 10,
          created_at: "2026-01-02T12:00:01.000Z",
        },
        {
          id: "item-de-outra-venda",
          organization_id: ORG,
          sale_id: "outra-venda",
          description: "De outro pedido",
          quantity: 9,
          unit_price_cents: 999,
          discount_cents: 0,
          total_cents: 8991,
          created_at: "2026-01-02T12:00:02.000Z",
        },
      ]),
    );
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);

    const resultado = await runAutomationForEvent(banco, eventoDeGanho());
    expect(resultado.status).toBe("ok");
    expect(recebidas).toHaveLength(1);

    const cabecalhos = recebidas[0]!;
    expect(cabecalhos["x-deskcomm-event"]).toBe("lead.won");
    const entrega = cabecalhos["x-webhook-delivery"];
    expect(entrega).toBe(idDaEntrega(EVENTO_GANHO, REGRA_GANHO, 0, [webhookDaCozinha()]));

    // A assinatura cobre o corpo NOVO, com os itens: sem isso, um item trocado
    // no meio do caminho passaria pelo HMAC.
    const assinatura = String(cabecalhos["x-webhook-signature"] ?? "");
    expect(assinatura).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    const [, v1] = assinatura.split(",").map((p) => p.split("=")[1]);
    const [, timestamp] = assinatura.split(",")[0]!.split("=");
    const esperado = createHmac("sha256", "s3cr3t")
      .update(`${timestamp}.${String(entrega)}.${corposCrus[0] ?? ""}`)
      .digest("hex");
    expect(v1).toBe(esperado);

    const corpo = corpos[0]!;
    expect(corpo.event).toBe("lead.won");
    expect(corpo.data.lead).toMatchObject({ id: LEAD, status: "won" });
    expect(corpo.data.items).toEqual([
      {
        id: "item-1",
        description: "Pizza margherita",
        quantity: 2,
        unit_price_cents: 2600,
        discount_cents: 0,
        total_cents: 5200,
      },
      {
        id: "item-2",
        description: "Refrigerante lata",
        quantity: 1,
        unit_price_cents: 800,
        discount_cents: 0,
        total_cents: 800,
      },
    ]);
    // A projeção é fechada: nada de atendente, comissão, empresa ou venda.
    const itensComoTexto = JSON.stringify(corpo.data.items);
    expect(itensComoTexto).not.toContain(EU);
    expect(itensComoTexto).not.toContain("commission_percent");
    expect(itensComoTexto).not.toContain("organization_id");
    expect(itensComoTexto).not.toContain("sale_id");
  });

  it("sem venda ligada ao negócio, a chave items não nasce no corpo", async () => {
    const tabelas = tabelasDoGanho([]);
    tabelas.crm_lead_links = [];
    const banco = bancoFalso(tabelas);
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);

    const resultado = await runAutomationForEvent(banco, eventoDeGanho());
    expect(resultado.status).toBe("ok");
    expect(recebidas).toHaveLength(1);
    expect(corpos[0]?.data).not.toHaveProperty("items");
    expect(corpos[0]?.data.lead).toMatchObject({ id: LEAD });
  });

  it("o Reenviar traz os itens da comanda que nasceu depois da primeira entrega, no mesmo Delivery", async () => {
    // O estado de produção: quando a automação dispara, a comanda do ganho
    // ainda não existe. O vínculo aparece depois, e é o Reenviar que o lê.
    const tabelas = tabelasDoGanho([
      itemDeOutraOrganizacao(),
      {
        id: "item-1",
        organization_id: ORG,
        sale_id: VENDA,
        description: "Pedido · Vendas",
        quantity: 1,
        unit_price_cents: 8400,
        discount_cents: 0,
        total_cents: 8400,
        created_at: "2026-01-02T12:00:05.000Z",
      },
    ]);
    tabelas.crm_lead_links = [vinculoDeOutraOrganizacao()];
    const banco = bancoFalso(tabelas);
    deps.criarClientDeSessao.mockResolvedValue(banco);
    deps.criarClientAdmin.mockReturnValue(banco);
    const entrega = idDaEntrega(EVENTO_GANHO, REGRA_GANHO, 0, [webhookDaCozinha()]);

    // 1. A primeira entrega sai sem a chave.
    await runAutomationForEvent(banco, eventoDeGanho());
    expect(recebidas).toHaveLength(1);
    expect(recebidas[0]?.["x-webhook-delivery"]).toBe(entrega);
    expect(corpos[0]?.data).not.toHaveProperty("items");
    const original = tabelas.automation_rule_runs?.[0];
    if (!original) throw new Error("o motor não gravou o run");

    // 2. A comanda do ganho nasce e é ligada ao negócio.
    tabelas.crm_lead_links = [vinculoDeOutraOrganizacao(), vinculoDaComanda()];

    // 3. O Reenviar remonta o corpo com os dados de agora.
    const resposta = await reenviar(original.id as string);
    expect(resposta.status).toBe(201);
    expect(recebidas).toHaveLength(2);
    expect(recebidas[1]?.["x-webhook-delivery"]).toBe(entrega);
    expect(recebidas[1]?.["x-webhook-attempt"]).toBe("2");
    expect(corpos[1]?.data.items).toEqual([
      {
        id: "item-1",
        description: "Pedido · Vendas",
        quantity: 1,
        unit_price_cents: 8400,
        discount_cents: 0,
        total_cents: 8400,
      },
    ]);
  });
});
