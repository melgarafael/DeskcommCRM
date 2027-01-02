import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { ErroDoProvedor, type PlanoParaProvedor } from "./contrato";
import {
  chavesDoSegredo,
  credencialDoPolar,
  criarAdaptadorPolar,
  erroDoPolar,
  EVENTOS_DO_WEBHOOK_POLAR,
  modoDaChavePolar,
  POLAR_API_BASE,
  POLAR_VERSION,
  verificarWebhookPolar,
  type DependenciasDoPolar,
} from "./polar";

/**
 * O ADAPTADOR DO POLAR contra um Polar de mentira que responde com a forma real
 * da API (openapi de api.polar.sh, versão 2026-10). Nenhuma chamada real: a
 * prova contra o sandbox é manual, com o token do dono, fora do CI.
 */

// Tokens de mentira MONTADOS em tempo de execução: literal com o prefixo real
// no repositório dispararia a varredura de segredo no push.
const TOKEN = ["polar", "oat", "TokenDeMentiraParaTestes0123"].join("_");
const CHAVE_TESTE = `teste:${TOKEN}`;
const CHAVE_REAL = `producao:${TOKEN}`;
const MARCA = "a1b2c3d4e5f60718";
const ORG = "11111111-1111-4111-8111-111111111111";
const PLANO_ID = "22222222-2222-4222-8222-222222222222";
const CLIENTE = "33333333-3333-4333-8333-333333333333";
const CHECKOUT = "44444444-4444-4444-8444-444444444444";
const AGORA = new Date("2026-12-21T12:00:00Z");

const PLANO: PlanoParaProvedor = { id: PLANO_ID, nome: "Básico", precoCents: 4900, moeda: "USD", intervalo: "mes" };

type Resposta = { status?: number; corpo?: unknown; headers?: Record<string, string> } | "rede_caiu";
type Responder = Resposta | Resposta[] | ((url: URL, corpo: unknown) => Resposta);
type Chamada = { rota: string; url: URL; headers: Headers; corpo: unknown };

/**
 * Cada rota é "MÉTODO /caminho" (sem a base e sem query). Lista = fila; a última
 * resposta se repete. Rota não declarada → 404 com o nome dela no `error`.
 */
function polarFalso(rotas: Record<string, Responder>, prefixo = "/v1") {
  const filas = new Map<string, Responder>(Object.entries(rotas).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));
  const chamadas: Chamada[] = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    const caminho = url.pathname.startsWith(prefixo) ? url.pathname.slice(prefixo.length) : url.pathname;
    const rota = `${init?.method ?? "GET"} ${caminho}`;
    const corpo = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    chamadas.push({ rota, url, headers: new Headers(init?.headers), corpo });
    const r = filas.get(rota);
    const resposta = typeof r === "function" ? r(url, corpo) : Array.isArray(r) ? (r.length > 1 ? r.shift() : r[0]) : r;
    if (resposta === undefined) return Response.json({ error: `rota_nao_declarada` , detail: rota }, { status: 404 });
    if (resposta === "rede_caiu") throw new TypeError("fetch failed");
    if (resposta.status === 204) return new Response(null, { status: 204 });
    return Response.json(resposta.corpo ?? {}, { status: resposta.status ?? 200, headers: resposta.headers });
  };
  return { fetchFalso, chamadas };
}

function montar(rotas: Record<string, Responder>, extra: Partial<DependenciasDoPolar> = {}, chave: string | null = CHAVE_TESTE) {
  const { fetchFalso, chamadas } = polarFalso(rotas);
  const esperas: number[] = [];
  const adaptador = criarAdaptadorPolar({
    lerChave: async () => chave,
    fetch: fetchFalso,
    esperar: async (ms) => {
      esperas.push(ms);
    },
    agora: () => AGORA,
    marca: MARCA,
    ...extra,
  });
  return { adaptador, chamadas, esperas };
}

const lista = (items: unknown[]) => ({ corpo: { items, pagination: { total_count: items.length, max_page: 1 } } });

function produto(extra: Record<string, unknown> = {}) {
  return {
    id: "prod-1",
    name: "Básico",
    recurring_interval: "month",
    is_archived: false,
    metadata: { plano_id: PLANO_ID, intervalo: "mes", cobranca_do_revendedor: MARCA },
    prices: [{ amount_type: "fixed", is_archived: false, price_currency: "usd", price_amount: 4900 }],
    ...extra,
  };
}

function assinatura(extra: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    status: "active",
    created_at: "2026-12-01T00:00:00Z",
    amount: 4900,
    current_period_start: "2026-12-01T00:00:00Z",
    current_period_end: "2027-01-01T00:00:00Z",
    trial_end: null,
    cancel_at_period_end: false,
    ends_at: null,
    ended_at: null,
    past_due_at: null,
    pending_update: null,
    ...extra,
  };
}

const checkoutAberto = {
  id: CHECKOUT,
  url: "https://sandbox.polar.sh/checkout/polar_c_abc",
  expires_at: "2026-12-22T12:00:00Z",
  status: "open",
};

describe("a credencial: ambiente da tela + token de organização", () => {
  it("abre teste e produção; o token vai sem o prefixo do ambiente", () => {
    expect(credencialDoPolar(CHAVE_TESTE)).toEqual({ modo: "teste", token: TOKEN });
    expect(credencialDoPolar(` ${CHAVE_REAL} `)).toEqual({ modo: "producao", token: TOKEN });
    expect(modoDaChavePolar(CHAVE_REAL)).toBe("producao");
  });

  it("recusa token sem ambiente, token pessoal (polar_pat_) e lixo", () => {
    expect(credencialDoPolar(TOKEN)).toBeNull();
    expect(credencialDoPolar(`teste:${["polar", "pat", "TokenPessoalDeMentira0123"].join("_")}`)).toBeNull();
    expect(credencialDoPolar("teste:sk_test_123456789012345678")).toBeNull();
    expect(modoDaChavePolar("")).toBeNull();
  });
});

describe("os erros do Polar", () => {
  it("401 é credencial; 403 sem código conhecido é escopo (credencial); 403 de negócio não é", () => {
    expect(erroDoPolar(401, { error: "Unauthorized", detail: "token polar_oat_x" })).toMatchObject({ status: 401, codigo: "chave_invalida", credencialInvalida: true });
    expect(erroDoPolar(403, { error: "insufficient_scope" })).toMatchObject({ codigo: "insufficient_scope", credencialInvalida: true });
    expect(erroDoPolar(403, { error: "AlreadyCanceledSubscription" })).toMatchObject({ codigo: "AlreadyCanceledSubscription", credencialInvalida: false, transitorio: false });
  });

  it("404 vira o resource_missing que a Conexão explica; 429 e 5xx são transitórios; 409 de trava também", () => {
    expect(erroDoPolar(404, { error: "ResourceNotFound" }).codigo).toBe("resource_missing");
    expect(erroDoPolar(429, null).transitorio).toBe(true);
    expect(erroDoPolar(502, null).transitorio).toBe(true);
    expect(erroDoPolar(409, { error: "SubscriptionLocked" }).transitorio).toBe(true);
    expect(erroDoPolar(409, { error: "SubscriptionNotScheduledToCancel" }).transitorio).toBe(false);
  });

  it("nunca leva o `detail` nem texto livre no código", () => {
    const e = erroDoPolar(422, { error: "texto livre com espaço e polar_oat_segredo", detail: [{ msg: "x" }] });
    expect(e.codigo).toBe("validacao");
    expect(e.message).not.toContain("segredo");
  });
});

describe("transporte", () => {
  it("base só a oficial ou loopback", () => {
    expect(() => criarAdaptadorPolar({ lerChave: async () => CHAVE_TESTE, marca: MARCA, baseUrl: "https://evil.example/v1" })).toThrow(/recusada/);
    expect(() => criarAdaptadorPolar({ lerChave: async () => CHAVE_TESTE, marca: MARCA, baseUrl: "http://127.0.0.1:9/polar/v1" })).not.toThrow();
  });

  it("o MODO escolhe a base: teste → sandbox-api, produção → api; token só no Authorization, versão fixada", async () => {
    for (const [chave, base] of [
      [CHAVE_TESTE, POLAR_API_BASE.teste],
      [CHAVE_REAL, POLAR_API_BASE.producao],
    ] as const) {
      const urls: string[] = [];
      const ad = criarAdaptadorPolar({
        lerChave: async () => chave,
        marca: MARCA,
        fetch: async (u, init) => {
          urls.push(String(u));
          const h = new Headers(init?.headers);
          expect(h.get("authorization")).toBe(`Bearer ${TOKEN}`);
          expect(h.get("polar-version")).toBe(POLAR_VERSION);
          return Response.json({ items: [] });
        },
      });
      await expect(ad.testarChave()).resolves.toMatchObject({ ok: true });
      expect(urls[0]!.startsWith(`${base}/customers/`)).toBe(true);
      expect(urls[0]).not.toContain(TOKEN);
    }
  });

  it("credencial de produção nunca vai ao dublê em loopback", async () => {
    const { adaptador, chamadas } = montar({}, { baseUrl: "http://127.0.0.1:9/polar/v1" }, CHAVE_REAL);
    await expect(adaptador.clienteExiste(CLIENTE)).rejects.toMatchObject({ codigo: "chave_real_fora_do_polar" });
    expect(chamadas).toHaveLength(0);
  });

  it("sem credencial gravada: sem_chave, credencial inválida, nenhuma chamada", async () => {
    const { adaptador, chamadas } = montar({}, {}, null);
    await expect(adaptador.clienteExiste(CLIENTE)).rejects.toMatchObject({ codigo: "sem_chave", credencialInvalida: true });
    expect(chamadas).toHaveLength(0);
  });

  it("GET se repete em 503 (no máximo 3 vezes, respeitando Retry-After até 5 s)", async () => {
    const { adaptador, chamadas, esperas } = montar({
      [`GET /customers/${CLIENTE}`]: [{ status: 503, headers: { "retry-after": "30" } }, { status: 503 }, { corpo: { id: CLIENTE } }],
    });
    await expect(adaptador.clienteExiste(CLIENTE)).resolves.toBe(true);
    expect(chamadas).toHaveLength(3);
    expect(esperas).toEqual([5000, 1000]);
  });

  it("POST NÃO se repete em 503 nem em queda de rede (sem idempotência, repetir poderia criar em dobro); repete em 429", async () => {
    const rede = montar({ "POST /customer-sessions/": "rede_caiu" });
    await expect(rede.adaptador.urlDeGerenciar({ clienteRef: CLIENTE, urlDeVolta: "https://crm.example.com/volta", organizacao: ORG })).rejects.toMatchObject({ codigo: "sem_resposta", transitorio: true });
    expect(rede.chamadas).toHaveLength(1);
    const fora = montar({ "POST /customer-sessions/": { status: 503 } });
    await expect(fora.adaptador.urlDeGerenciar({ clienteRef: CLIENTE, urlDeVolta: "https://crm.example.com/volta", organizacao: ORG })).rejects.toMatchObject({ status: 503 });
    expect(fora.chamadas).toHaveLength(1);
    const limite = montar({
      "POST /customer-sessions/": [{ status: 429 }, { status: 201, corpo: { customer_portal_url: "https://sandbox.polar.sh/portal/x" } }],
    });
    await expect(limite.adaptador.urlDeGerenciar({ clienteRef: CLIENTE, urlDeVolta: "https://crm.example.com/volta", organizacao: ORG })).resolves.toBe("https://sandbox.polar.sh/portal/x");
    expect(limite.chamadas).toHaveLength(2);
  });

  it("resposta fora do formato vira resposta_invalida, não ZodError", async () => {
    const { adaptador } = montar({ [`GET /customers/${CLIENTE}`]: { corpo: { sem_id: true } } });
    await expect(adaptador.clienteExiste(CLIENTE)).rejects.toBeInstanceOf(ErroDoProvedor);
  });
});

describe("testarChave", () => {
  it("modo exigido diferente recusa SEM mandar o token", async () => {
    const { adaptador, chamadas } = montar({}, {}, CHAVE_REAL);
    await expect(adaptador.testarChave({ modoExigido: "teste" })).resolves.toEqual({ ok: false, motivo: "modo_divergente", modo: "producao" });
    expect(chamadas).toHaveLength(0);
  });

  it("401 → chave_invalida; 403 → sem_permissao; formato errado → chave_invalida sem chamada", async () => {
    await expect(montar({ "GET /customers/": { status: 401, corpo: { error: "Unauthorized" } } }).adaptador.testarChave()).resolves.toEqual({ ok: false, motivo: "chave_invalida" });
    await expect(montar({ "GET /customers/": { status: 403, corpo: { error: "insufficient_scope" } } }).adaptador.testarChave()).resolves.toEqual({ ok: false, motivo: "sem_permissao" });
    const lixo = montar({}, {}, "teste:qualquer-coisa");
    await expect(lixo.adaptador.testarChave()).resolves.toEqual({ ok: false, motivo: "chave_invalida" });
    expect(lixo.chamadas).toHaveLength(0);
  });
});

describe("garantirCliente: um cliente por empresa, pelo external_id", () => {
  const org = { id: ORG, nome: "Loja da Ana", email: "ana@example.com", documento: null };

  it("já existe pelo external_id → reusa, sem criar", async () => {
    const { adaptador, chamadas } = montar({ [`GET /customers/external/${ORG}`]: { corpo: { id: CLIENTE, external_id: ORG } } });
    await expect(adaptador.garantirCliente(org)).resolves.toBe(CLIENTE);
    expect(chamadas.map((c) => c.rota)).toEqual([`GET /customers/external/${ORG}`]);
  });

  it("não existe → cria com external_id e metadata da empresa", async () => {
    const { adaptador, chamadas } = montar({
      [`GET /customers/external/${ORG}`]: { status: 404, corpo: { error: "ResourceNotFound" } },
      "POST /customers/": { status: 201, corpo: { id: CLIENTE, external_id: ORG } },
    });
    await expect(adaptador.garantirCliente(org)).resolves.toBe(CLIENTE);
    expect(chamadas[1]!.corpo).toEqual({ email: "ana@example.com", name: "Loja da Ana", external_id: ORG, metadata: { organization_id: ORG } });
  });

  it("e-mail já usado por cliente SEM external_id → adota e amarra à empresa", async () => {
    const { adaptador, chamadas } = montar({
      [`GET /customers/external/${ORG}`]: { status: 404 },
      "POST /customers/": { status: 422, corpo: { detail: [{ msg: "email already exists" }] } },
      "GET /customers/": lista([{ id: CLIENTE, external_id: null }]),
      [`PATCH /customers/${CLIENTE}`]: { corpo: { id: CLIENTE, external_id: ORG } },
    });
    await expect(adaptador.garantirCliente(org)).resolves.toBe(CLIENTE);
    expect(chamadas.find((c) => c.rota === "GET /customers/")!.url.searchParams.get("email")).toBe("ana@example.com");
    expect(chamadas.at(-1)!.corpo).toEqual({ external_id: ORG, metadata: { organization_id: ORG } });
  });

  it("e-mail de cliente de OUTRA empresa → recusa, não rouba o cliente", async () => {
    const { adaptador, chamadas } = montar({
      [`GET /customers/external/${ORG}`]: { status: 404 },
      "POST /customers/": { status: 422 },
      "GET /customers/": lista([{ id: CLIENTE, external_id: "99999999-9999-4999-8999-999999999999" }]),
    });
    await expect(adaptador.garantirCliente(org)).rejects.toMatchObject({ codigo: "email_de_outra_empresa", transitorio: false });
    expect(chamadas.some((c) => c.rota.startsWith("PATCH"))).toBe(false);
  });
});

describe("iniciarAssinatura: produto privado do plano + checkout", () => {
  const base = {
    clienteRef: CLIENTE,
    orgId: ORG,
    plano: PLANO,
    trialAte: null,
    urlDeVolta: "https://crm.example.com/cobranca/volta?para=painel",
    chaveIdempotencia: "k1",
  };

  it("sem produto da instalação → cria PRIVADO, recorrente, com o preço e a marca; o checkout leva produto, cliente e metadata", async () => {
    const { adaptador, chamadas } = montar({
      "GET /products/": lista([]),
      "POST /products/": { status: 201, corpo: produto({ id: "prod-novo" }) },
      "POST /checkouts/": { status: 201, corpo: checkoutAberto },
    });
    const r = await adaptador.iniciarAssinatura(base);
    expect(r).toEqual({ url: checkoutAberto.url, expiraEm: new Date("2026-12-22T12:00:00Z"), assinaturaRef: null, sessaoId: CHECKOUT });
    const busca = chamadas[0]!.url.searchParams;
    expect(busca.get("metadata[plano_id]")).toBe(PLANO_ID);
    expect(busca.get("metadata[cobranca_do_revendedor]")).toBe(MARCA);
    expect(chamadas[1]!.corpo).toEqual({
      name: "Básico",
      visibility: "private",
      recurring_interval: "month",
      prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 4900 }],
      metadata: { plano_id: PLANO_ID, intervalo: "mes", cobranca_do_revendedor: MARCA },
    });
    expect(chamadas[2]!.corpo).toMatchObject({
      products: ["prod-novo"],
      customer_id: CLIENTE,
      metadata: { organization_id: ORG, plano_id: PLANO_ID },
      allow_trial: false,
      return_url: base.urlDeVolta,
    });
    expect(new URL((chamadas[2]!.corpo as { success_url: string }).success_url).searchParams.get("voltou")).toBe("1");
  });

  it("produto existente com o mesmo preço → nada de PATCH; com preço velho → regrava o preço", async () => {
    const igual = montar({ "GET /products/": lista([produto()]), "POST /checkouts/": { status: 201, corpo: checkoutAberto } });
    await igual.adaptador.iniciarAssinatura(base);
    expect(igual.chamadas.some((c) => c.rota.startsWith("PATCH"))).toBe(false);

    const velho = produto({ prices: [{ amount_type: "fixed", is_archived: false, price_currency: "usd", price_amount: 3900 }] });
    const mudou = montar({
      "GET /products/": lista([velho]),
      "PATCH /products/prod-1": { corpo: produto() },
      "POST /checkouts/": { status: 201, corpo: checkoutAberto },
    });
    await mudou.adaptador.iniciarAssinatura(base);
    expect(mudou.chamadas.find((c) => c.rota === "PATCH /products/prod-1")!.corpo).toEqual({
      name: "Básico",
      prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: 4900 }],
    });
  });

  it("produto de OUTRO intervalo ou de outra instalação não serve: cria o certo", async () => {
    const { adaptador, chamadas } = montar({
      "GET /products/": lista([produto({ recurring_interval: "year" }), produto({ id: "prod-alheio", metadata: { cobranca_do_revendedor: "outra" } })]),
      "POST /products/": { status: 201, corpo: produto({ id: "prod-novo" }) },
      "POST /checkouts/": { status: 201, corpo: checkoutAberto },
    });
    await adaptador.iniciarAssinatura(base);
    expect(chamadas.map((c) => c.rota)).toContain("POST /products/");
  });

  it("⭐ o teste grátis vira dias INTEIROS para cima: o plano de 7 dias com o link gerado logo depois chega como 7, não 6", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([produto()]), "POST /checkouts/": { status: 201, corpo: checkoutAberto } });
    // 21/12/2026: plano atribuído e link gerado 5 s depois = 6,99994 dias → o Polar mostrava "6 dias grátis".
    await adaptador.iniciarAssinatura({ ...base, trialAte: new Date(AGORA.getTime() + 7 * 86_400_000 - 5_000) });
    expect(chamadas.at(-1)!.corpo).toMatchObject({ allow_trial: true, trial_interval: "day", trial_interval_count: 7 });
    await adaptador.iniciarAssinatura({ ...base, trialAte: new Date(AGORA.getTime() + 2.4 * 86_400_000) });
    expect(chamadas.at(-1)!.corpo).toMatchObject({ trial_interval_count: 3 });
  });

  it("⭐ o checkout fala o idioma da empresa (es → es, pt-BR → pt); sem idioma, o Polar escolhe pelo navegador", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([produto()]), "POST /checkouts/": { status: 201, corpo: checkoutAberto } });
    await adaptador.iniciarAssinatura({ ...base, idioma: "es" });
    expect(chamadas.at(-1)!.corpo).toMatchObject({ locale: "es" });
    await adaptador.iniciarAssinatura({ ...base, idioma: "pt-BR" });
    expect(chamadas.at(-1)!.corpo).toMatchObject({ locale: "pt" });
    await adaptador.iniciarAssinatura({ ...base, idioma: null });
    expect(chamadas.at(-1)!.corpo).not.toHaveProperty("locale");
  });

  it("⭐ compra direta: checkout SEM cliente, com os dias do plano, a marca e o {CHECKOUT_ID} cru na volta", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([produto()]), "POST /checkouts/": { status: 201, corpo: checkoutAberto } });
    await adaptador.compraDireta!.iniciar({ plano: PLANO, trialDias: 7, urlDeVolta: "https://crm.exemplo/compra", idioma: "es", ip: "190.0.0.1" });
    const corpo = chamadas.at(-1)!.corpo as Record<string, unknown>;
    expect(corpo).toMatchObject({
      success_url: "https://crm.exemplo/compra?checkout_id={CHECKOUT_ID}",
      metadata: { compra_direta: "1", plano_id: PLANO_ID, cobranca_do_revendedor: MARCA, idioma: "es" },
      allow_trial: true, trial_interval: "day", trial_interval_count: 7, locale: "es", customer_ip_address: "190.0.0.1",
    });
    expect(corpo).not.toHaveProperty("customer_id");
  });

  it("⭐ compra direta: o clique do anúncio vai nos metadados e nunca troca as chaves do sistema", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([produto()]), "POST /checkouts/": { status: 201, corpo: checkoutAberto } });
    await adaptador.compraDireta!.iniciar({
      plano: PLANO, trialDias: 7, urlDeVolta: "https://crm.exemplo/compra", idioma: null, ip: null,
      rastro: { meta_fbc: "fb.1.1.clique", navegador: "Mozilla/5.0", plano_id: "outro", compra_direta: "0" },
    });
    expect((chamadas.at(-1)!.corpo as { metadata: unknown }).metadata).toEqual({
      meta_fbc: "fb.1.1.clique", navegador: "Mozilla/5.0", compra_direta: "1", plano_id: PLANO_ID, cobranca_do_revendedor: MARCA,
    });
  });

  it("⭐ compra direta: lê só o que é desta instalação, e pago = succeeded", async () => {
    const id = "aaaaaaaa-0000-4000-8000-00000000000a";
    const doPolar = (extra: Record<string, unknown> = {}) => ({
      ...checkoutAberto, id, status: "succeeded", customer_id: "cli-1", customer_email: "ana@loja.com", customer_name: null,
      customer_billing_address: { country: "MX" }, metadata: { compra_direta: "1", plano_id: PLANO_ID, cobranca_do_revendedor: MARCA, idioma: "es" }, ...extra,
    });
    const ler = async (corpo: unknown) =>
      montar({ [`GET /checkouts/${id}`]: { corpo }, "GET /customers/cli-1": { corpo: { id: "cli-1", external_id: null } } }).adaptador.compraDireta!.ler(id);
    expect(await ler(doPolar())).toEqual({ situacao: "paga", planoId: PLANO_ID, idioma: "es", clienteRef: "cli-1", email: "ana@loja.com", nome: null, pais: "MX", organizacao: null });
    expect(await ler(doPolar({ status: "open", customer_id: null }))).toMatchObject({ situacao: "pendente" });
    expect(await ler(doPolar({ status: "confirmed" }))).toMatchObject({ situacao: "pendente" });
    expect(await ler(doPolar({ status: "expired" }))).toMatchObject({ situacao: "encerrada" });
    expect(await ler(doPolar({ metadata: { compra_direta: "1", plano_id: PLANO_ID, cobranca_do_revendedor: "outra" } }))).toBeNull();
    expect(await ler(doPolar({ metadata: { organization_id: "x" } }))).toBeNull();
    expect(await montar({}).adaptador.compraDireta!.ler("nao-e-uuid")).toBeNull();
  });

  it("plano fora de USD é recusado antes de tocar no Polar", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([]) });
    await expect(adaptador.iniciarAssinatura({ ...base, plano: { ...PLANO, moeda: "BRL" } })).rejects.toMatchObject({ codigo: "moeda_nao_suportada" });
    expect(chamadas.filter((c) => c.rota.startsWith("POST"))).toHaveLength(0);
  });

  it("link que não é https é recusado (resposta adulterada nunca vira redirect)", async () => {
    const { adaptador } = montar({
      "GET /products/": lista([produto()]),
      "POST /checkouts/": { status: 201, corpo: { ...checkoutAberto, url: "javascript:alert(1)" } },
    });
    await expect(adaptador.iniciarAssinatura(base)).rejects.toMatchObject({ codigo: "resposta_invalida" });
  });
});

describe("ajuste proporcional", () => {
  it("produto avulso da instalação + preço avulso do valor no checkout", async () => {
    const { adaptador, chamadas } = montar({
      "GET /products/": lista([]),
      "POST /products/": { status: 201, corpo: produto({ id: "prod-ajuste", recurring_interval: null }) },
      "POST /checkouts/": { status: 201, corpo: checkoutAberto },
    });
    const r = await adaptador.iniciarAjusteProporcional({ clienteRef: CLIENTE, orgId: ORG, plano: PLANO, valorCents: 1234, chaveIdempotencia: "troca-1", urlDeVolta: "https://crm.example.com/x" });
    expect(r).toEqual({ pagamentoRef: CHECKOUT, url: checkoutAberto.url });
    expect(chamadas[1]!.corpo).toMatchObject({ visibility: "private", metadata: { tipo: "ajuste_proporcional", moeda: "usd", cobranca_do_revendedor: MARCA } });
    expect(chamadas[1]!.corpo).not.toHaveProperty("recurring_interval");
    expect(chamadas[2]!.corpo).toMatchObject({
      products: ["prod-ajuste"],
      prices: { "prod-ajuste": [{ amount_type: "fixed", price_currency: "usd", price_amount: 1234 }] },
      metadata: { tipo: "ajuste_proporcional", organization_id: ORG },
    });
  });

  it("estado do checkout → pendente / pago / encerrado", async () => {
    for (const [status, esperado] of [
      ["open", "pendente"],
      ["confirmed", "pendente"],
      ["succeeded", "pago"],
      ["expired", "encerrado"],
      ["failed", "encerrado"],
    ] as const) {
      const { adaptador } = montar({ [`GET /checkouts/${CHECKOUT}`]: { corpo: { ...checkoutAberto, status } } });
      await expect(adaptador.lerPagamentoProporcional(CHECKOUT)).resolves.toBe(esperado);
    }
  });
});

describe("expirarSessao: o Polar não fecha checkout pela API", () => {
  it("sessão aberta (ou com pagamento em voo) → recusa NÃO transitória, nunca finge que expirou", async () => {
    for (const status of ["open", "confirmed", "succeeded"]) {
      const { adaptador } = montar({ [`GET /checkouts/${CHECKOUT}`]: { corpo: { ...checkoutAberto, status } } });
      await expect(adaptador.expirarSessao(CHECKOUT)).rejects.toMatchObject({ codigo: "sessao_nao_expira_no_polar", transitorio: false });
    }
  });

  it("já expirada, falhada ou apagada (404) → efeito desejado", async () => {
    await expect(montar({ [`GET /checkouts/${CHECKOUT}`]: { corpo: { ...checkoutAberto, status: "expired" } } }).adaptador.expirarSessao(CHECKOUT)).resolves.toBeUndefined();
    await expect(montar({ [`GET /checkouts/${CHECKOUT}`]: { status: 404 } }).adaptador.expirarSessao(CHECKOUT)).resolves.toBeUndefined();
  });

  it("id de outro provedor (cs_ da Stripe) recusa sem chamar", async () => {
    const { adaptador, chamadas } = montar({});
    await expect(adaptador.expirarSessao("cs_test_123")).rejects.toMatchObject({ codigo: "sessao_de_outro_provedor" });
    expect(chamadas).toHaveLength(0);
  });
});

describe("lerSituacao", () => {
  const ler = (assinaturas: unknown[], pedidos: unknown[] = [], extra: Record<string, Responder> = {}) =>
    montar({ "GET /subscriptions/": lista(assinaturas), "GET /orders/": lista(pedidos), ...extra }).adaptador.lerSituacao({ clienteRef: CLIENTE, organizacao: ORG });
  const pago = { id: "ord-1", created_at: "2026-12-01T00:01:00Z", paid: true, total_amount: 4900, subscription_id: "sub-1" };

  it("ativa e paga: existe, próximo vencimento = fim do período, preço = amount", async () => {
    const s = await ler([assinatura()], [pago]);
    expect(s).toMatchObject({
      assinaturaRef: "sub-1",
      existe: true,
      assinaturasVivas: 1,
      cancelada: false,
      emAtraso: false,
      jaPagou: true,
      proximoVencimento: new Date("2027-01-01T00:00:00Z"),
      periodoPagoDesde: new Date("2026-12-01T00:00:00Z"),
      precoCents: 4900,
      linkDePagamento: null,
      statusBruto: "active",
    });
  });

  it("past_due: em atraso desde o past_due_at do Polar", async () => {
    const s = await ler([assinatura({ status: "past_due", past_due_at: "2027-01-01T03:00:00Z" })], [pago]);
    expect(s).toMatchObject({ existe: true, emAtraso: true, vencidaDesde: new Date("2027-01-01T03:00:00Z") });
  });

  it("trialing: não existe ainda (sem pagamento), teste no provedor até o trial_end", async () => {
    const s = await ler([assinatura({ status: "trialing", trial_end: "2026-12-28T00:00:00Z" })]);
    expect(s).toMatchObject({ existe: false, assinaturasVivas: 1, emTesteNoProvedorAte: new Date("2026-12-28T00:00:00Z"), proximoVencimento: new Date("2026-12-28T00:00:00Z"), jaPagou: false });
  });

  it("trial_ended (teste acabou sem cartão) e unpaid contam como encerradas", async () => {
    for (const status of ["trial_ended", "unpaid", "canceled", "incomplete_expired"]) {
      const s = await ler([assinatura({ status })]);
      expect(s, status).toMatchObject({ existe: false, assinaturasVivas: 0, cancelada: true, statusBruto: `${status}:encerrada` });
    }
  });

  it("cancelamento agendado: cancelaNoFim", async () => {
    expect(await ler([assinatura({ cancel_at_period_end: true })], [pago])).toMatchObject({ cancelaNoFim: true, statusBruto: "active:cancela_no_fim" });
  });

  it("troca agendada (pending_update): o preço conferido é o do produto NOVO", async () => {
    const s = await ler([assinatura({ pending_update: { product_id: "prod-2" } })], [pago], {
      "GET /products/prod-2": { corpo: produto({ id: "prod-2", prices: [{ amount_type: "fixed", is_archived: false, price_currency: "usd", price_amount: 9900 }] }) },
    });
    expect(s).toMatchObject({ precoCents: 9900, statusBruto: "active:troca_agendada" });
  });

  it("pedido pago DEPOIS do fim de uma assinatura encerrada → pagamentoSemAssinaturaViva", async () => {
    const encerrada = assinatura({ status: "canceled", ended_at: "2026-12-10T00:00:00Z" });
    const s = await ler([encerrada], [{ ...pago, created_at: "2026-12-15T00:00:00Z" }]);
    expect(s.pagamentoSemAssinaturaViva).toBe(true);
    expect((await ler([encerrada], [pago])).pagamentoSemAssinaturaViva).toBe(false);
  });

  it("pedido de valor zero ou do ajuste avulso (sem assinatura) não conta como pagamento da assinatura", async () => {
    const s = await ler([assinatura({ status: "trialing" })], [{ ...pago, total_amount: 0 }, { ...pago, id: "ord-2", subscription_id: null }]);
    expect(s.jaPagou).toBe(false);
  });

  it("duas vivas = cobrança dupla visível; principal é a mais recente", async () => {
    const s = await ler([assinatura(), assinatura({ id: "sub-2", created_at: "2026-12-05T00:00:00Z" })], [pago]);
    expect(s).toMatchObject({ assinaturasVivas: 2, assinaturaRef: "sub-2" });
  });
});

describe("troca de plano e cancelamento", () => {
  it("trocarPlano: produto do plano novo, sem proração, na virada do ciclo (next_period)", async () => {
    const { adaptador, chamadas } = montar({ "GET /products/": lista([produto({ id: "prod-2" })]), "PATCH /subscriptions/sub-1": { corpo: assinatura() } });
    await adaptador.trocarPlano({ assinaturaRef: "sub-1", plano: PLANO });
    expect(chamadas.at(-1)!.corpo).toEqual({ product_id: "prod-2", proration_behavior: "next_period" });
  });

  it("cancelarNoFim: cancel_at_period_end", async () => {
    const { adaptador, chamadas } = montar({ "PATCH /subscriptions/sub-1": { corpo: assinatura({ cancel_at_period_end: true }) } });
    await adaptador.cancelarNoFim("sub-1");
    expect(chamadas[0]!.corpo).toEqual({ cancel_at_period_end: true });
  });

  it("clienteExiste: 404 e cliente apagado → false", async () => {
    expect(await montar({ [`GET /customers/${CLIENTE}`]: { status: 404 } }).adaptador.clienteExiste(CLIENTE)).toBe(false);
    expect(await montar({ [`GET /customers/${CLIENTE}`]: { corpo: { id: CLIENTE, deleted_at: "2026-12-01T00:00:00Z" } } }).adaptador.clienteExiste(CLIENTE)).toBe(false);
  });
});

describe("impostoPorFora", () => {
  const comPais = (billing_address: unknown) =>
    montar({ [`GET /customers/${CLIENTE}`]: { corpo: { id: CLIENTE, billing_address } } }).adaptador.impostoPorFora!(CLIENTE);

  it("Estados Unidos, Canadá e Índia somam o imposto; os demais já o trazem no preço", async () => {
    expect(await Promise.all(["US", "CA", "IN"].map((country) => comPais({ country })))).toEqual([true, true, true]);
    expect(await Promise.all(["MX", "AR", "ES", "PY"].map((country) => comPais({ country })))).toEqual([false, false, false, false]);
    expect(await comPais(null)).toBe(false);
  });
});

describe("aviso: cadastro do endpoint", () => {
  const URL_DO_AVISO = "https://crm.example.com/api/v1/webhooks/cobranca/polar";

  it("cria o endpoint (raw, versão fixada, eventos da cobrança) e NÃO apaga nada antes de confirmar", async () => {
    const { adaptador, chamadas } = montar({
      "POST /webhooks/endpoints": { status: 201, corpo: { id: "we-novo", secret: "whsec_c2VncmVkbw==" } },
      "GET /webhooks/endpoints": lista([
        { id: "we-novo", url: URL_DO_AVISO, name: `Cobrança do revendedor · ${MARCA}` },
        { id: "we-velho", url: URL_DO_AVISO, name: null },
        { id: "we-dominio-antigo", url: "https://antigo.example.com/x", name: `Cobrança do revendedor · ${MARCA}` },
        { id: "we-alheio", url: "https://outro.example.com/x", name: "outro sistema" },
      ]),
      "DELETE /webhooks/endpoints/we-velho": { status: 204 },
      "DELETE /webhooks/endpoints/we-dominio-antigo": { status: 404 },
    });
    const preparo = await adaptador.prepararWebhook(URL_DO_AVISO, "dono@example.com");
    expect("segredo" in preparo && preparo.segredo).toBe("whsec_c2VncmVkbw==");
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.corpo).toEqual({
      url: URL_DO_AVISO,
      name: `Cobrança do revendedor · ${MARCA}`,
      format: "raw",
      events: [...EVENTOS_DO_WEBHOOK_POLAR],
      api_version: POLAR_VERSION,
    });
    if (!("segredo" in preparo)) throw new Error("esperava aviso automático");
    await preparo.confirmar();
    const apagados = chamadas.filter((c) => c.rota.startsWith("DELETE")).map((c) => c.rota);
    expect(apagados).toEqual(["DELETE /webhooks/endpoints/we-velho", "DELETE /webhooks/endpoints/we-dominio-antigo"]);
  });

  it("desfazer apaga só o novo", async () => {
    const { adaptador, chamadas } = montar({
      "POST /webhooks/endpoints": { status: 201, corpo: { id: "we-novo", secret: "whsec_c2VncmVkbw==" } },
      "DELETE /webhooks/endpoints/we-novo": { status: 204 },
    });
    const preparo = await adaptador.prepararWebhook(URL_DO_AVISO, "");
    if (!("segredo" in preparo)) throw new Error("esperava aviso automático");
    await preparo.desfazer();
    expect(chamadas.map((c) => c.rota)).toEqual(["POST /webhooks/endpoints", "DELETE /webhooks/endpoints/we-novo"]);
  });

  it("portal do cliente: customer_portal_url, só https", async () => {
    const ok = montar({ "POST /customer-sessions/": { status: 201, corpo: { customer_portal_url: "https://polar.sh/portal/abc" } } });
    await expect(ok.adaptador.urlDeGerenciar({ clienteRef: CLIENTE, urlDeVolta: "https://crm.example.com/v", organizacao: ORG })).resolves.toBe("https://polar.sh/portal/abc");
    expect(ok.chamadas[0]!.corpo).toEqual({ customer_id: CLIENTE, return_url: "https://crm.example.com/v" });
    const http = montar({ "POST /customer-sessions/": { status: 201, corpo: { customer_portal_url: "http://polar.sh/portal/abc" } } });
    await expect(http.adaptador.urlDeGerenciar({ clienteRef: CLIENTE, urlDeVolta: "https://crm.example.com/v", organizacao: ORG })).rejects.toMatchObject({ codigo: "resposta_invalida" });
  });
});

describe("aviso: assinatura Standard Webhooks", () => {
  // Segredo de mentira no formato do Polar (whsec_ + base64), montado em tempo de execução.
  const SEGREDO = ["whsec", Buffer.from("segredo-de-teste-com-32-bytes!!!").toString("base64")].join("_");
  const CORPO = JSON.stringify({ type: "subscription.updated", timestamp: "2026-12-21T12:00:00Z", data: { id: "sub-1", customer_id: CLIENTE } });
  const TS = String(Math.floor(AGORA.getTime() / 1000));

  function assinar(chave: Buffer, id = "msg_abc", ts = TS, corpo = CORPO): string {
    return createHmac("sha256", chave).update(`${id}.${ts}.${corpo}`, "utf8").digest("base64");
  }
  function cabecalhos(assinatura: string, id = "msg_abc", ts = TS): Headers {
    return new Headers({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": assinatura });
  }
  const padrao = chavesDoSegredo(SEGREDO)[0]!;

  it("⭐ segredo whsec_ no padrão (base64 decodificado): aceita, id = webhook-id, cliente = customer_id", () => {
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(padrao)}`), SEGREDO, AGORA)).toEqual({
      eventoId: "msg_abc",
      tipo: "subscription.updated",
      clienteRef: CLIENTE,
    });
  });

  it("segredo legado (bytes do segredo inteiro) também confere", () => {
    const legado = Buffer.from(SEGREDO, "utf8");
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(legado)}`), SEGREDO, AGORA)).not.toBeNull();
  });

  it("várias assinaturas no cabeçalho (rotação): basta uma válida", () => {
    const errada = Buffer.alloc(32, 7).toString("base64");
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${errada} v1,${assinar(padrao)}`), SEGREDO, AGORA)).not.toBeNull();
  });

  it("recusa: assinatura errada, corpo trocado, segredo de outro, sem cabeçalho", () => {
    const boa = `v1,${assinar(padrao)}`;
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${Buffer.alloc(32).toString("base64")}`), SEGREDO, AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO.replace("sub-1", "sub-2"), cabecalhos(boa), SEGREDO, AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO, cabecalhos(boa), "whsec_b3V0cm8tc2VncmVkbw==", AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO, new Headers(), SEGREDO, AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO, cabecalhos(boa), "", AGORA)).toBeNull();
  });

  it("recusa fora da janela de 5 min (nos dois sentidos) e relógio inválido", () => {
    const velho = String(Number(TS) - 301);
    const futuro = String(Number(TS) + 301);
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(padrao, "msg_abc", velho)}`, "msg_abc", velho), SEGREDO, AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(padrao, "msg_abc", futuro)}`, "msg_abc", futuro), SEGREDO, AGORA)).toBeNull();
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(padrao)}`), SEGREDO, new Date(Number.NaN))).toBeNull();
  });

  it("id com caractere estranho é recusado (vira external_id e chave de idempotência)", () => {
    expect(verificarWebhookPolar(CORPO, cabecalhos(`v1,${assinar(padrao, "msg abc")}`, "msg abc"), SEGREDO, AGORA)).toBeNull();
  });

  it("corpo assinado que não é JSON → null, sem lançar", () => {
    const corpo = "não é json";
    expect(verificarWebhookPolar(corpo, cabecalhos(`v1,${assinar(padrao, "msg_abc", TS, corpo)}`), SEGREDO, AGORA)).toBeNull();
  });

  it("⭐ aviso de compra direta traz o CHECKOUT: do próprio checkout ou da assinatura que nasceu dele", () => {
    const ler = (corpo: string) => verificarWebhookPolar(corpo, cabecalhos(`v1,${assinar(padrao, "msg_abc", TS, corpo)}`), SEGREDO, AGORA);
    const metadata = { compra_direta: "1" };
    expect(ler(JSON.stringify({ type: "checkout.updated", data: { id: CHECKOUT, customer_id: null, metadata } }))).toMatchObject({ compraDiretaRef: CHECKOUT, clienteRef: null });
    expect(ler(JSON.stringify({ type: "subscription.created", data: { id: "sub-1", customer_id: CLIENTE, checkout_id: CHECKOUT, metadata } }))).toMatchObject({ compraDiretaRef: CHECKOUT, clienteRef: CLIENTE });
    // Assinatura feita pelo painel da empresa: segue o caminho de sempre.
    expect(ler(JSON.stringify({ type: "subscription.created", data: { id: "sub-1", customer_id: CLIENTE, checkout_id: CHECKOUT, metadata: { organization_id: "x" } } }))).not.toHaveProperty("compraDiretaRef");
  });

  it("evento de cliente: o próprio id é o cliente; evento sem cliente → clienteRef null", () => {
    const deCliente = JSON.stringify({ type: "customer.updated", data: { id: CLIENTE } });
    expect(verificarWebhookPolar(deCliente, cabecalhos(`v1,${assinar(padrao, "msg_abc", TS, deCliente)}`), SEGREDO, AGORA)?.clienteRef).toBe(CLIENTE);
    const semCliente = JSON.stringify({ type: "checkout.updated", data: { id: CHECKOUT, customer_id: null } });
    expect(verificarWebhookPolar(semCliente, cabecalhos(`v1,${assinar(padrao, "msg_abc", TS, semCliente)}`), SEGREDO, AGORA)?.clienteRef).toBeNull();
  });
});
