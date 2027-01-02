import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentos, bancoFalso, operacao, type BancoFalso, type Cadeia, type Resposta } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  ligada: true,
  segredo: "whsec_teste" as string | null,
  sinal: { eventoId: "evt_1", tipo: "invoice.paid", clienteRef: "cus_1" } as { eventoId: string; tipo: string; clienteRef: string | null; compraDiretaRef?: string } | null,
  concluir: vi.fn(),
  permitido: true,
  baldes: [] as string[],
  aviso: vi.fn(),
  args: [] as unknown[],
  erro: vi.fn(),
  banco: undefined as unknown as BancoFalso,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.ligada }));
vi.mock("@/lib/cobranca/configuracao", () => ({ segredoDoWebhook: async () => h.segredo }));
vi.mock("@/lib/cobranca/compra-direta", () => ({ concluirCompraDireta: h.concluir }));
vi.mock("@/lib/cobranca/provedores", () => ({
  adaptador: () => ({
    verificarWebhook: (...args: unknown[]) => {
      h.args = args;
      return h.sinal;
    },
  }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (balde: string) => {
    h.baldes.push(balde);
    return { allowed: h.permitido };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.aviso, error: h.erro, info: vi.fn() } }));

import { POST } from "./route";

const ORG = "cccccccc-0000-4000-8000-000000000001";

interface Mundo {
  duplicado: boolean;
  statusExistente: string;
  dona: { organization_id: string } | null;
  erroDona: boolean;
  /** A leitura da empresa LANÇA (rede/fetch abortado), em vez de devolver erro. */
  lancaDona: boolean;
  emit: Resposta;
}
let m: Mundo;

function responder(c: Cadeia): Resposta {
  if (c.tabela === "webhook_events_log") {
    const op = operacao(c);
    if (op === "insert") return m.duplicado ? { error: { code: "23505", message: "dup" } } : { data: { id: "linha-1", status: "received" } };
    if (op === "select") return { data: { id: "linha-1", status: m.statusExistente } };
    return { data: null };
  }
  if (c.tabela === "cobranca_assinaturas") {
    if (m.lancaDona) throw new TypeError("fetch failed");
    return m.erroDona ? { error: { code: "08000", message: "sem banco" } } : { data: m.dona };
  }
  return {};
}

const pedido = (provedor = "stripe", corpo = '{"id":"evt_1"}', ip: string | null = "10.0.0.1") =>
  POST(
    new NextRequest(`http://localhost/api/v1/webhooks/cobranca/${provedor}`, {
      method: "POST",
      body: corpo,
      headers: { "stripe-signature": "t=1,v1=ab", ...(ip ? { "x-forwarded-for": ip } : {}) },
    }),
    { params: Promise.resolve({ provedor }) },
  );
const doLog = (op: string) => h.banco.cadeias.filter((c) => c.tabela === "webhook_events_log" && operacao(c) === op);
const gravado = () => argumentos(doLog("insert")[0]!, "insert")?.[0] as Record<string, unknown> | undefined;
const emits = () => h.banco.rpcs.filter((r) => r.nome === "emit_event");
const TOKEN_ASAAS = ["token", "do", "aviso", "0123456789abcdef"].join("_");
const doAsaas = (headers: Record<string, string>) =>
  POST(
    new NextRequest("http://localhost/api/v1/webhooks/cobranca/asaas", { method: "POST", body: '{"id":"evt_1"}', headers }),
    { params: Promise.resolve({ provedor: "asaas" }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.ligada = true;
  h.segredo = "whsec_teste";
  h.sinal = { eventoId: "evt_1", tipo: "invoice.paid", clienteRef: "cus_1" };
  h.permitido = true;
  h.baldes = [];
  h.args = [];
  m = { duplicado: false, statusExistente: "received", dona: { organization_id: ORG }, erroDona: false, lancaDona: false, emit: { data: "ev-1" } };
  h.banco = bancoFalso(responder, () => m.emit);
});

describe("webhook da cobrança", () => {
  it("provedor fora da lista, chave desligada ou sem segredo: 404 e nada gravado", async () => {
    expect((await pedido("mercadopago")).status).toBe(404);
    h.ligada = false;
    expect((await pedido()).status).toBe(404);
    h.ligada = true;
    h.segredo = null;
    expect((await pedido()).status).toBe(404);
    expect(h.banco.cadeias.filter((c) => c.tabela === "webhook_events_log")).toEqual([]);
  });

  it("⭐ assinatura inválida: 401 e deixa RASTRO que o dono vê (linha valid_signature=false, sem org, sem id, sem cabeçalhos)", async () => {
    h.sinal = null;
    expect((await pedido()).status).toBe(401);
    expect(gravado()).toEqual({
      organization_id: null, provider: "stripe", raw_body: "{}", headers: null, signature_header: null,
      valid_signature: false, external_id: null, status: "error", error_message: "assinatura_invalida",
    });
    expect(h.aviso).toHaveBeenCalledWith("cobranca.webhook_recusado", { provedor: "stripe", motivo: "assinatura_invalida" });
    expect(emits()).toEqual([]);
  });

  it("⭐ válido: ponteiro sem org, sem cabeçalhos e com corpo {id,type}; emite o sinal e fecha a linha", async () => {
    const res = await pedido();
    expect(res.status).toBe(200);
    expect(gravado()).toEqual({
      organization_id: null, provider: "stripe", raw_body: '{"id":"evt_1","type":"invoice.paid"}', headers: null,
      signature_header: "t=1,v1=ab", valid_signature: true, external_id: "evt_1", event_type: "invoice.paid", status: "received",
    });
    expect(emits()[0]?.args).toEqual({
      p_event_type: "cobranca.sinal", p_entity_kind: "organization", p_entity_id: ORG,
      p_payload: { provedor: "stripe", evento_id: "evt_1", tipo: "invoice.paid" }, p_metadata: { origem: "webhook_cobranca" }, p_organization_id: ORG,
    });
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("⭐ duplicado já processado: 200 sem emitir", async () => {
    m.duplicado = true;
    m.statusExistente = "processed";
    expect((await pedido()).status).toBe(200);
    expect(emits()).toEqual([]);
  });

  it("⭐ duplicado ainda received (o emit anterior falhou): emite de novo e fecha a linha", async () => {
    m.duplicado = true;
    expect((await pedido()).status).toBe(200);
    expect(emits()).toHaveLength(1);
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
  });

  it("cliente desconhecido: linha error com o motivo, 200 e nenhum sinal (a reconciliação cura)", async () => {
    m.dona = null;
    expect((await pedido()).status).toBe(200);
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "error", error_message: "cliente_desconhecido" });
    expect(emits()).toEqual([]);
  });

  describe("compra pelo site, antes de existir empresa", () => {
    beforeEach(() => {
      m.dona = null;
      h.sinal = { eventoId: "evt_1", tipo: "subscription.created", clienteRef: "cus_1", compraDiretaRef: "chk_1" };
    });

    it("⭐ paga: o aviso cria a empresa e segue como aviso dela (sinal emitido, linha fechada)", async () => {
      h.concluir.mockResolvedValue({ tipo: "pronta", organizationId: ORG });
      expect((await pedido("polar")).status).toBe(200);
      expect(h.concluir).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ checkoutRef: "chk_1" }));
      expect(emits()[0]?.args).toMatchObject({ p_organization_id: ORG });
      expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
    });

    it("⭐ checkout só aberto: fecha a linha sem virar 'aviso sem empresa' na Visão geral do dono", async () => {
      h.concluir.mockResolvedValue({ tipo: "pendente" });
      expect((await pedido("polar")).status).toBe(200);
      expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "processed" });
      expect(emits()).toEqual([]);
    });

    it("⭐ pagou com e-mail que já tem conta: vira aviso sem empresa, que o dono VÊ", async () => {
      h.concluir.mockResolvedValue({ tipo: "email_ja_tem_conta", email: "a@b.c" });
      expect((await pedido("polar")).status).toBe(200);
      expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "error", error_message: "cliente_desconhecido" });
    });

    it("falha ao criar: 503 e a linha segue received (o provedor reentrega)", async () => {
      h.concluir.mockRejectedValue(new Error("banco"));
      expect((await pedido("polar")).status).toBe(503);
      expect(doLog("update")).toEqual([]);
    });

    it("cliente que já tem empresa não passa pela compra", async () => {
      m.dona = { organization_id: ORG };
      expect((await pedido("polar")).status).toBe(200);
      expect(h.concluir).not.toHaveBeenCalled();
    });
  });

  it("emit que falha: 503 e a linha fica received (o provedor reentrega)", async () => {
    m.emit = { data: null, error: { code: "XX000", message: "boom" } };
    expect((await pedido()).status).toBe(503);
    expect(doLog("update")).toEqual([]);
  });

  it("⭐ Efi: a URL do aviso chega ao adaptador — é dela que saem o token e a empresa (o corpo não autentica nada)", async () => {
    h.sinal = { eventoId: "efi:09027955:1", tipo: "notification", clienteRef: `org:${ORG}` };
    const url = `http://localhost/api/v1/webhooks/cobranca/efi?org=org%3A${ORG}&token=tok-do-aviso`;
    const res = await POST(new NextRequest(url, { method: "POST", body: "notification=09027955" }), { params: Promise.resolve({ provedor: "efi" }) });
    expect(res.status).toBe(200);
    const [corpoCru, , segredo, , recebida] = h.args as [string, Headers, string, Date, URL];
    expect(corpoCru).toBe("notification=09027955");
    expect(segredo).toBe("whsec_teste");
    expect(recebida.searchParams.get("token")).toBe("tok-do-aviso");
    expect(recebida.searchParams.get("org")).toBe(`org:${ORG}`);
    // O ponteiro é do Efi e o id é o DELE: é o que a reentrega deduplica.
    expect(argumentos(doLog("insert")[0]!, "insert")?.[0]).toMatchObject({
      provider: "efi",
      external_id: "efi:09027955:1",
      event_type: "notification",
      organization_id: null,
    });
  });

  it("⭐ Efi também autentica por token estático: aviso válido de empresa desconhecida acima do balde dá 200 SEM gravar linha", async () => {
    h.sinal = { eventoId: "efi:09027955:1", tipo: "notification", clienteRef: `org:${ORG}` };
    m.dona = null;
    h.permitido = false;
    const url = `http://localhost/api/v1/webhooks/cobranca/efi?org=org%3A${ORG}&token=tok-do-aviso`;
    const res = await POST(new NextRequest(url, { method: "POST", body: "notification=09027955" }), { params: Promise.resolve({ provedor: "efi" }) });
    expect(res.status).toBe(200);
    expect(h.baldes).toEqual(["cobranca-webhook-desconhecido:efi"]);
    expect(doLog("insert")).toEqual([]);
    expect(emits()).toEqual([]);
  });

  it("controle: a Stripe assina cada aviso e não passa pelo balde de desconhecidos", async () => {
    m.dona = null;
    h.permitido = false;
    expect((await pedido()).status).toBe(200);
    expect(h.baldes).toEqual([]);
    expect(doLog("insert")).toHaveLength(1);
  });

  it("⭐ Polar também assina cada aviso: cliente desconhecido grava o ponteiro, sem passar pelo balde de desconhecidos", async () => {
    h.sinal = { eventoId: "polar_evt_1", tipo: "subscription.updated", clienteRef: "cli_polar_1" };
    m.dona = null;
    h.permitido = false;
    expect((await pedido("polar")).status).toBe(200);
    expect(h.baldes).toEqual([]);
    expect(gravado()).toMatchObject({ provider: "polar", external_id: "polar_evt_1", organization_id: null });
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "error", error_message: "cliente_desconhecido" });
    expect(emits()).toEqual([]);
  });

  it("⭐ a leitura da empresa falha: 500 com o ponteiro received e o motivo, o erro no log, e sem emitir", async () => {
    m.erroDona = true;
    expect((await pedido()).status).toBe(500);
    expect(gravado()).toEqual({
      organization_id: null, provider: "stripe", raw_body: '{"id":"evt_1","type":"invoice.paid"}', headers: null,
      signature_header: "t=1,v1=ab", valid_signature: true, external_id: "evt_1", event_type: "invoice.paid",
      status: "received", error_message: "falha_ao_identificar_empresa",
    });
    expect(h.erro).toHaveBeenCalledWith("cobranca.empresa_nao_identificada", { provedor: "stripe", codigo: "08000" });
    expect(emits()).toEqual([]);
  });

  it("⭐ a leitura da empresa LANÇA: 500, mas o ponteiro fica gravado (o aviso não se perde) — #3870", async () => {
    // Sem o `catch`, a exceção subia e o 500 saía sem linha nenhuma: a
    // reentrega do provedor era a única esperança de rastro.
    m.lancaDona = true;
    expect((await pedido()).status).toBe(500);
    expect(gravado()).toMatchObject({
      organization_id: null,
      provider: "stripe",
      valid_signature: true,
      external_id: "evt_1",
      status: "received",
      error_message: "falha_ao_identificar_empresa",
    });
    expect(h.erro).toHaveBeenCalledWith("cobranca.leitura_da_empresa_falhou", {
      provedor: "stripe",
      motivo: "TypeError",
    });
    expect(emits()).toEqual([]);
  });

  it("⭐ a reentrega depois da falha de leitura fecha a mesma linha e apaga o motivo", async () => {
    m.duplicado = true;
    m.statusExistente = "received";
    expect((await pedido()).status).toBe(200);
    expect(emits()).toHaveLength(1);
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "processed", error_message: null });
  });

  it.each([
    ["corpo vazio", "   ", "corpo_vazio"],
    ["corpo que não é JSON", '{"id":', "corpo_malformado"],
  ])("⭐ %s: 401 com o motivo nomeado, e o corpo fica fora da linha", async (_nome, corpo, motivo) => {
    h.sinal = null;
    expect((await pedido("stripe", corpo)).status).toBe(401);
    expect(gravado()).toMatchObject({ raw_body: "{}", headers: null, status: "error", error_message: motivo });
    expect(h.aviso).toHaveBeenCalledWith("cobranca.webhook_recusado", { provedor: "stripe", motivo });
  });

  it("⭐ o corpo recusado não vai para a linha nem para o log de aplicação", async () => {
    h.sinal = null;
    await pedido("stripe", '{"cliente":{"email":"cliente@exemplo.com","cpf":"12345678901"}}');
    const rastro = JSON.stringify([h.banco.cadeias, h.aviso.mock.calls]);
    expect(rastro).not.toContain("cliente@exemplo.com");
    expect(rastro).not.toContain("12345678901");
  });

  it("⭐ aviso VÁLIDO nunca recebe 429, mesmo com o balde de recusas cheio (a reativação de quem pagou não espera)", async () => {
    h.permitido = false;
    expect((await pedido()).status).toBe(200);
    expect(h.baldes).toEqual([]);
  });

  it("assinatura inválida acima de 120/min do mesmo IP: 429 e nenhuma linha", async () => {
    h.sinal = null;
    h.permitido = false;
    expect((await pedido()).status).toBe(429);
    expect(h.baldes).toEqual(["cobranca-webhook-recusado:10.0.0.1"]);
    expect(doLog("insert")).toEqual([]);
  });

  it("recusa sem proxy à frente conta num balde próprio de recusas (só recusas o dividem)", async () => {
    h.sinal = null;
    await pedido("stripe", '{"id":"evt_1"}', null);
    expect(h.baldes).toEqual(["cobranca-webhook-recusado:sem-proxy"]);
  });

  it("corpo acima de 1 MB: 413", async () => {
    expect((await pedido("stripe", "x".repeat(1_048_577))).status).toBe(413);
    expect(doLog("insert")).toEqual([]);
  });
});

describe("webhook da cobrança pelo Asaas (PR 3b)", () => {
  it("⭐ Asaas: o token do cabeçalho nunca é gravado — nem como assinatura, que só a Stripe tem", async () => {
    const res = await doAsaas({ "asaas-access-token": TOKEN_ASAAS, "stripe-signature": "t=1,v1=forjada" });
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ provider: "asaas", signature_header: null, headers: null });
    expect(JSON.stringify([h.banco.cadeias, h.banco.rpcs])).not.toContain(TOKEN_ASAAS);
  });

  it("Asaas com token errado: 401, a linha de recusa sem token e sem assinatura", async () => {
    h.sinal = null;
    expect((await doAsaas({ "asaas-access-token": TOKEN_ASAAS, "stripe-signature": "t=1,v1=forjada" })).status).toBe(401);
    expect(gravado()).toMatchObject({ provider: "asaas", signature_header: null, valid_signature: false, raw_body: "{}" });
    expect(JSON.stringify(h.banco.cadeias)).not.toContain(TOKEN_ASAAS);
  });

  it("⭐ token vazado inundando com clientes que não existem: acima do balde, 200 SEM gravar linha (429 pararia a fila do Asaas)", async () => {
    m.dona = null;
    h.permitido = false;
    const res = await doAsaas({ "asaas-access-token": TOKEN_ASAAS, "x-forwarded-for": "10.0.0.9" });
    expect(res.status).toBe(200);
    // Trocar o x-forwarded-for não troca o balde: a chave é global por provedor.
    await doAsaas({ "asaas-access-token": TOKEN_ASAAS, "x-forwarded-for": "10.0.0.10" });
    expect(h.baldes).toEqual(["cobranca-webhook-desconhecido:asaas", "cobranca-webhook-desconhecido:asaas"]);
    expect(doLog("insert")).toEqual([]);
  });

  it("abaixo do balde, o aviso de cliente desconhecido do Asaas segue gravado como antes (a reconciliação cura)", async () => {
    m.dona = null;
    expect((await doAsaas({ "asaas-access-token": TOKEN_ASAAS })).status).toBe(200);
    expect(doLog("insert")).toHaveLength(1);
    expect(argumentos(doLog("update")[0]!, "update")?.[0]).toMatchObject({ status: "error", error_message: "cliente_desconhecido" });
  });

  it("⭐ leitura da empresa falhando acima do balde: 200 SEM gravar e sem log de erro, como o aviso de cliente desconhecido", async () => {
    m.erroDona = true;
    h.permitido = false;
    expect((await doAsaas({ "asaas-access-token": TOKEN_ASAAS })).status).toBe(200);
    expect(h.baldes).toEqual(["cobranca-webhook-desconhecido:asaas"]);
    expect(doLog("insert")).toEqual([]);
    expect(h.erro).not.toHaveBeenCalled();
    expect(emits()).toEqual([]);
  });

  it("leitura da empresa falhando abaixo do balde: 500 com o ponteiro received e o motivo", async () => {
    m.erroDona = true;
    expect((await doAsaas({ "asaas-access-token": TOKEN_ASAAS })).status).toBe(500);
    expect(h.baldes).toEqual(["cobranca-webhook-desconhecido:asaas"]);
    expect(gravado()).toMatchObject({ status: "received", error_message: "falha_ao_identificar_empresa" });
  });

  it("controle: aviso VÁLIDO de cliente conhecido do Asaas nunca passa por balde nenhum", async () => {
    h.permitido = false;
    expect((await doAsaas({ "asaas-access-token": TOKEN_ASAAS })).status).toBe(200);
    expect(h.baldes).toEqual([]);
  });
});
