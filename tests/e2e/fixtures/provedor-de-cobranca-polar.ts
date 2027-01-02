/**
 * Dialeto Polar do dublê do provedor de cobrança: o subconjunto da API 2026-10 que
 * `lib/cobranca/provedores/polar.ts` usa, em /polar/v1 do MESMO servidor (o app
 * aponta para `${COBRANCA_API_BASE_URL_TESTE}/polar/v1`). ASSINA os avisos de
 * verdade, no padrão Standard Webhooks (`webhook-id`, `webhook-timestamp` e
 * `webhook-signature: v1,<base64>` = HMAC-SHA256 da chave em base64 depois de
 * `whsec_`), e os manda à rota real do app.
 *
 * Mais estrito que o Polar onde o contrato do adaptador é: token fora de
 * `polar_oat_`, `Polar-Version` diferente de 2026-10, token em query, produto que
 * não seja privado ou sem a marca da instalação, e aviso sem `format: raw` dão erro.
 *
 * Páginas humanas: /polar-checkout/:id (o "Pagar") e /polar-portal/:cliente.
 * Controle do teste: `cobrarAgora` e `enviarAvisoForjado`.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const VERSAO = "2026-10";
const DIA_MS = 86_400_000;
const TOKEN = /^polar_oat_[A-Za-z0-9_-]{16,256}$/;
const EVENTOS_CONHECIDOS = new Set([
  "checkout.created", "checkout.updated", "order.created", "order.paid", "order.updated",
  "subscription.created", "subscription.updated", "subscription.active", "subscription.canceled",
  "subscription.uncanceled", "subscription.revoked", "subscription.past_due", "subscription.paused", "subscription.resumed",
  "customer.created", "customer.updated",
]);

interface ClientePolar { id: string; email: string; name: string; external_id: string | null; metadata: Record<string, unknown>; created_at: string }
interface PrecoPolar { id: string; amount_type: "fixed"; is_archived: boolean; price_currency: string; price_amount: number }
interface ProdutoPolar {
  id: string; name: string; visibility: string; recurring_interval: "month" | "year" | null; is_archived: boolean;
  metadata: Record<string, string>; prices: PrecoPolar[]; created_at: string;
}
interface CheckoutPolar {
  id: string; status: "open" | "confirmed" | "succeeded" | "expired" | "failed"; customer_id: string | null; product_id: string;
  valor: number; moeda: string; success_url: string; return_url: string | null; trial_dias: number;
  metadata: Record<string, unknown>; expires_at: string; created_at: string;
  /** Compra direta: só existe depois do pagamento (medido no sandbox em 22/12/2026). */
  customer_email: string | null;
}
export interface AssinaturaPolar {
  id: string; customer_id: string; product_id: string; status: string; amount: number; currency: string;
  created_at: string; current_period_start: string; current_period_end: string; trial_end: string | null;
  cancel_at_period_end: boolean; ends_at: string | null; ended_at: string | null; past_due_at: string | null;
  pending_update: { product_id: string } | null;
  /** O Polar copia o metadata do checkout e aponta para ele. */
  checkout_id: string; metadata: Record<string, unknown>;
}
interface PedidoPolar { id: string; customer_id: string; subscription_id: string | null; total_amount: number; paid: boolean; created_at: string }
interface EndpointPolar { id: string; url: string; name: string; secret: string; events: string[]; api_version: string }

export interface ChamadaPolar { metodo: string; caminho: string; query: Record<string, string>; corpo: Record<string, unknown> | null; token: string; versao: string | null }
export interface AvisoPolarEntregue { eventoId: string; tipo: string; status: number }

export interface DublePolar {
  readonly chamadas: readonly ChamadaPolar[];
  readonly avisos: readonly AvisoPolarEntregue[];
  urlDoWebhook(): string | null;
  segredoDoWebhook(): string | null;
  eventosDoWebhook(): readonly string[];
  /** Quantos avisos estão cadastrados (o conectar de novo tem de deixar um só). */
  quantosWebhooks(): number;
  clienteDaOrg(orgId: string): string | null;
  clientePorEmail(email: string): string | null;
  produtosDoPlano(planoId: string): readonly { id: string; name: string; visibility: string; preco: number; moeda: string }[];
  assinaturasDe(cliente: string): readonly AssinaturaPolar[];
  /** Encerra o teste grátis e paga a 1ª renovação. */
  cobrarAgora(cliente: string): Promise<void>;
  /** Aviso com assinatura errada; devolve o status HTTP que o app respondeu. */
  enviarAvisoForjado(cliente: string): Promise<number>;
}

export interface DialetoPolar {
  api(req: IncomingMessage, res: ServerResponse, url: URL, bruto: string): Promise<void>;
  pagina(req: IncomingMessage, res: ServerResponse, url: URL, bruto: string): Promise<void>;
  readonly controle: DublePolar;
}

/** O que o Polar manda: `v1,<base64>` do HMAC-SHA256 de `${id}.${ts}.${corpo}`, com a chave em base64 depois de `whsec_`. */
export function assinarAvisoPolar(segredo: string, id: string, ts: number, corpo: string): string {
  const chave = Buffer.from(segredo.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", chave).update(`${id}.${ts}.${corpo}`, "utf8").digest("base64")}`;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapar = (texto: string) => texto.replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);
const dolares = (centavos: number) => `US$ ${(centavos / 100).toFixed(2)}`;
const iso = (ms: number) => new Date(ms).toISOString();

function json(res: ServerResponse, status: number, corpo: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(corpo));
}
function naoAchou(res: ServerResponse): void {
  json(res, 404, { error: "ResourceNotFound", detail: "Not found" });
}
function invalido(res: ServerResponse, campo: string, msg: string): void {
  json(res, 422, { detail: [{ loc: ["body", campo], msg, type: "value_error" }] });
}
function pagina(res: ServerResponse, status: number, titulo: string, corpo: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${titulo}</title></head><body><h1>${titulo}</h1>${corpo}</body></html>`);
}

export function criarDialetoPolar(baseAtual: () => string): DialetoPolar {
  const chamadas: ChamadaPolar[] = [];
  const avisos: AvisoPolarEntregue[] = [];
  const clientes = new Map<string, ClientePolar>();
  const produtos = new Map<string, ProdutoPolar>();
  const checkouts = new Map<string, CheckoutPolar>();
  const assinaturas = new Map<string, AssinaturaPolar>();
  const pedidos = new Map<string, PedidoPolar>();
  let endpoints: EndpointPolar[] = [];

  const lista = (itens: unknown[]) => ({ items: itens, pagination: { total_count: itens.length, max_page: 1 } });
  const objCliente = (c: ClientePolar) => ({ ...c, deleted_at: null, modified_at: null });
  const objProduto = (p: ProdutoPolar) => ({ ...p, organization_id: "org-polar-dublê", modified_at: null });
  const objCheckout = (c: CheckoutPolar) => ({
    id: c.id, status: c.status, url: `${baseAtual()}/polar-checkout/${c.id}`, expires_at: c.expires_at, created_at: c.created_at,
    customer_id: c.customer_id, product_id: c.product_id, amount: c.valor, currency: c.moeda, success_url: c.success_url, metadata: c.metadata,
    customer_email: c.customer_email, customer_name: null, customer_billing_address: { country: "MX" },
  });
  const objPedido = (o: PedidoPolar) => ({ ...o, status: o.paid ? "paid" : "pending", currency: "usd" });
  const objEndpoint = (e: EndpointPolar) => ({ id: e.id, url: e.url, name: e.name, format: "raw", events: e.events, secret: e.secret, created_at: iso(Date.now()) });
  const assinaturasDe = (cliente: string) =>
    [...assinaturas.values()].filter((a) => a.customer_id === cliente).sort((x, y) => y.created_at.localeCompare(x.created_at));
  const precoEmVigor = (p: ProdutoPolar) => p.prices.find((x) => !x.is_archived);

  async function enviar(tipo: string, dados: unknown): Promise<void> {
    for (const e of endpoints.filter((x) => x.events.includes(tipo))) {
      const id = `msg_${randomBytes(12).toString("hex")}`;
      const ts = Math.floor(Date.now() / 1000);
      const corpo = JSON.stringify({ type: tipo, timestamp: iso(Date.now()), data: dados });
      const r = await fetch(e.url, {
        method: "POST",
        headers: {
          "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(ts),
          "webhook-signature": assinarAvisoPolar(e.secret, id, ts, corpo),
        },
        body: corpo,
      });
      avisos.push({ eventoId: id, tipo, status: r.status });
      if (!r.ok) throw new Error(`o app respondeu ${r.status} ao aviso ${tipo}: ${(await r.text()).slice(0, 300)}`);
    }
  }

  function precoDoCorpo(precos: unknown): PrecoPolar | null {
    const p = Array.isArray(precos) ? (precos[0] as Record<string, unknown> | undefined) : undefined;
    if (!p || p.amount_type !== "fixed" || typeof p.price_amount !== "number" || typeof p.price_currency !== "string") return null;
    return { id: randomUUID(), amount_type: "fixed", is_archived: false, price_currency: p.price_currency, price_amount: p.price_amount };
  }

  async function pagarCheckout(c: CheckoutPolar, email: string | null = null): Promise<void> {
    const produto = produtos.get(c.product_id);
    if (!produto) throw new Error(`checkout ${c.id} sem produto`);
    const agora = Date.now();
    if (c.customer_id === null) {
      // Sem cliente: ele nasce no pagamento, com o e-mail digitado (o mesmo e-mail reusa o cliente).
      if (!email) throw new Error(`checkout ${c.id} sem e-mail`);
      const existente = [...clientes.values()].find((x) => x.email === email);
      const novo: ClientePolar = existente ?? { id: randomUUID(), email, name: "", external_id: null, metadata: {}, created_at: iso(agora) };
      clientes.set(novo.id, novo);
      c.customer_id = novo.id;
      c.customer_email = email;
    }
    const cliente = c.customer_id;
    c.status = "succeeded";
    if (produto.recurring_interval === null) {
      // Avulso (ajuste proporcional): só o pedido pago.
      const o: PedidoPolar = { id: randomUUID(), customer_id: cliente, subscription_id: null, total_amount: c.valor, paid: true, created_at: iso(agora) };
      pedidos.set(o.id, o);
      await enviar("checkout.updated", objCheckout(c));
      await enviar("order.paid", objPedido(o));
      return;
    }
    const periodo = (produto.recurring_interval === "year" ? 365 : 30) * DIA_MS;
    const fimDoTeste = c.trial_dias > 0 ? agora + c.trial_dias * DIA_MS : null;
    const a: AssinaturaPolar = {
      id: randomUUID(), customer_id: cliente, product_id: produto.id, status: fimDoTeste ? "trialing" : "active",
      amount: c.valor, currency: c.moeda, created_at: iso(agora), current_period_start: iso(agora),
      current_period_end: iso(fimDoTeste ?? agora + periodo), trial_end: fimDoTeste ? iso(fimDoTeste) : null,
      cancel_at_period_end: false, ends_at: null, ended_at: null, past_due_at: null, pending_update: null,
      checkout_id: c.id, metadata: c.metadata,
    };
    assinaturas.set(a.id, a);
    // Com teste grátis, o Polar emite um pedido de US$ 0 PAGO (billing_reason subscription_create,
    // medido no sandbox em 21/12/2026): ele não pode contar como pagamento.
    const o: PedidoPolar = { id: randomUUID(), customer_id: cliente, subscription_id: a.id, total_amount: fimDoTeste ? 0 : c.valor, paid: true, created_at: iso(agora) };
    pedidos.set(o.id, o);
    await enviar("checkout.updated", objCheckout(c));
    await enviar("subscription.created", a);
    if (!fimDoTeste) await enviar("subscription.active", a);
    await enviar("order.paid", objPedido(o));
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL, bruto: string): Promise<void> {
    const metodo = req.method ?? "GET";
    const cab = (nome: string) => (typeof req.headers[nome] === "string" ? (req.headers[nome] as string) : null);
    const autorizacao = cab("authorization") ?? "";
    const token = autorizacao.startsWith("Bearer ") ? autorizacao.slice(7) : "";
    const versao = cab("polar-version");
    const query: Record<string, string> = Object.fromEntries(url.searchParams);
    let corpo: Record<string, unknown> | null = null;
    if (bruto !== "") {
      try {
        corpo = JSON.parse(bruto) as Record<string, unknown>;
      } catch {
        return json(res, 400, { error: "BadRequest", detail: "JSON inválido" });
      }
    }
    const p = url.pathname.replace(/^\/polar\/v1/, "");
    chamadas.push({ metodo, caminho: p, query, corpo, token, versao });

    if (!TOKEN.test(token)) return json(res, 401, { error: "invalid_token", detail: "The access token provided is expired, revoked, malformed, or invalid." });
    if (Object.values(query).some((v) => v.includes("polar_oat_"))) return json(res, 400, { error: "BadRequest", detail: "token em query string" });
    if (versao !== VERSAO) return json(res, 400, { error: "BadRequest", detail: `Polar-Version ${String(versao)} ≠ ${VERSAO}` });

    // ── Clientes ─────────────────────────────────────────────────────────
    if (metodo === "GET" && p === "/customers/") {
      const achados = [...clientes.values()].filter((c) => !query.email || c.email === query.email);
      return json(res, 200, lista(achados.slice(0, Number(query.limit ?? "10")).map(objCliente)));
    }
    if (metodo === "POST" && p === "/customers/") {
      const email = String(corpo?.email ?? "");
      const externo = corpo?.external_id == null ? null : String(corpo.external_id);
      if (!email.includes("@")) return invalido(res, "email", "email inválido");
      if ([...clientes.values()].some((c) => c.email === email)) return invalido(res, "email", "A customer with this email address already exists.");
      if (externo && [...clientes.values()].some((c) => c.external_id === externo)) return invalido(res, "external_id", "A customer with this external ID already exists.");
      const c: ClientePolar = { id: randomUUID(), email, name: String(corpo?.name ?? ""), external_id: externo, metadata: (corpo?.metadata as Record<string, unknown>) ?? {}, created_at: iso(Date.now()) };
      clientes.set(c.id, c);
      return json(res, 201, objCliente(c));
    }
    let achado = /^\/customers\/external\/([^/]+)$/.exec(p);
    if (metodo === "GET" && achado) {
      const c = [...clientes.values()].find((x) => x.external_id === decodeURIComponent(achado?.[1] ?? ""));
      return c ? json(res, 200, objCliente(c)) : naoAchou(res);
    }
    achado = /^\/customers\/([0-9a-f-]{36})$/.exec(p);
    if (achado) {
      const c = clientes.get(achado[1] ?? "");
      if (!c) return naoAchou(res);
      if (metodo === "GET") return json(res, 200, objCliente(c));
      if (metodo === "PATCH") {
        if (corpo?.external_id != null) c.external_id = String(corpo.external_id);
        return json(res, 200, objCliente(c));
      }
    }

    // ── Produtos ─────────────────────────────────────────────────────────
    if (metodo === "GET" && p === "/products/") {
      const filtros = [...url.searchParams].filter(([k]) => /^metadata\[[^\]]+\]$/.test(k)).map(([k, v]) => [k.slice(9, -1), v] as const);
      const achados = [...produtos.values()]
        .filter((x) => filtros.every(([k, v]) => x.metadata[k] === v))
        .filter((x) => query.is_archived !== "false" || !x.is_archived)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return json(res, 200, lista(achados.map(objProduto)));
    }
    if (metodo === "POST" && p === "/products/") {
      const metadata = (corpo?.metadata ?? {}) as Record<string, string>;
      const preco = precoDoCorpo(corpo?.prices);
      if (corpo?.visibility !== "private") return invalido(res, "visibility", "o adaptador cria só produto privado");
      if (!metadata.cobranca_do_revendedor) return invalido(res, "metadata", "produto sem a marca da instalação");
      if (!preco) return invalido(res, "prices", "preço fixo obrigatório");
      const intervalo = corpo?.recurring_interval === "month" || corpo?.recurring_interval === "year" ? corpo.recurring_interval : null;
      const x: ProdutoPolar = {
        id: randomUUID(), name: String(corpo?.name ?? ""), visibility: "private", recurring_interval: intervalo,
        is_archived: false, metadata, prices: [preco], created_at: iso(Date.now()),
      };
      produtos.set(x.id, x);
      return json(res, 201, objProduto(x));
    }
    achado = /^\/products\/([0-9a-f-]{36})$/.exec(p);
    if (achado) {
      const x = produtos.get(achado[1] ?? "");
      if (!x) return naoAchou(res);
      if (metodo === "GET") return json(res, 200, objProduto(x));
      if (metodo === "PATCH") {
        if (typeof corpo?.name === "string") x.name = corpo.name;
        const preco = corpo?.prices === undefined ? null : precoDoCorpo(corpo.prices);
        if (corpo?.prices !== undefined && !preco) return invalido(res, "prices", "preço fixo obrigatório");
        if (preco) x.prices = [...x.prices.map((q) => ({ ...q, is_archived: true })), preco];
        return json(res, 200, objProduto(x));
      }
    }

    // ── Checkout ─────────────────────────────────────────────────────────
    if (metodo === "POST" && p === "/checkouts/") {
      const ids = Array.isArray(corpo?.products) ? (corpo.products as string[]) : [];
      const produto = produtos.get(ids[0] ?? "");
      const cliente = clientes.get(String(corpo?.customer_id ?? ""));
      if (!produto) return invalido(res, "products", "produto inexistente");
      const direta = corpo?.customer_id === undefined && (corpo?.metadata as Record<string, unknown> | undefined)?.compra_direta === "1";
      if (!cliente && !direta) return invalido(res, "customer_id", "cliente inexistente");
      if (typeof corpo?.success_url !== "string") return invalido(res, "success_url", "obrigatório");
      const avulso = (corpo?.prices as Record<string, unknown> | undefined)?.[produto.id];
      const preco = avulso === undefined ? precoEmVigor(produto) : precoDoCorpo(avulso);
      if (!preco) return invalido(res, "prices", "preço inválido");
      const comTeste = corpo?.allow_trial === true && corpo?.trial_interval === "day" && typeof corpo?.trial_interval_count === "number";
      const agora = Date.now();
      const c: CheckoutPolar = {
        id: randomUUID(), status: "open", customer_id: cliente?.id ?? null, customer_email: cliente?.email ?? null, product_id: produto.id, valor: preco.price_amount, moeda: preco.price_currency,
        success_url: corpo.success_url, return_url: typeof corpo?.return_url === "string" ? corpo.return_url : null,
        trial_dias: comTeste ? Number(corpo?.trial_interval_count) : 0, metadata: (corpo?.metadata as Record<string, unknown>) ?? {},
        expires_at: iso(agora + DIA_MS), created_at: iso(agora),
      };
      c.success_url = c.success_url.replace("{CHECKOUT_ID}", c.id);
      checkouts.set(c.id, c);
      return json(res, 201, objCheckout(c));
    }
    achado = /^\/checkouts\/([0-9a-f-]{36})$/.exec(p);
    if (metodo === "GET" && achado) {
      const c = checkouts.get(achado[1] ?? "");
      return c ? json(res, 200, objCheckout(c)) : naoAchou(res);
    }

    // ── Assinaturas e pedidos ────────────────────────────────────────────
    if (metodo === "GET" && p === "/subscriptions/") return json(res, 200, lista(assinaturasDe(query.customer_id ?? "")));
    if (metodo === "GET" && p === "/orders/") {
      const doCliente = [...pedidos.values()].filter((o) => o.customer_id === query.customer_id).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return json(res, 200, lista(doCliente.map(objPedido)));
    }
    achado = /^\/subscriptions\/([0-9a-f-]{36})$/.exec(p);
    if (metodo === "PATCH" && achado) {
      const a = assinaturas.get(achado[1] ?? "");
      if (!a) return naoAchou(res);
      if (a.status === "canceled") return json(res, 403, { error: "AlreadyCanceledSubscription", detail: "This subscription is already canceled." });
      if (typeof corpo?.product_id === "string") {
        if (corpo.proration_behavior !== "next_period") return json(res, 400, { error: "BadRequest", detail: "o adaptador troca só com next_period" });
        if (!produtos.has(corpo.product_id)) return invalido(res, "product_id", "produto inexistente");
        a.pending_update = { product_id: corpo.product_id };
      }
      if (corpo?.cancel_at_period_end === true) {
        a.cancel_at_period_end = true;
        a.ends_at = a.current_period_end;
      }
      await enviar("subscription.updated", a);
      if (a.cancel_at_period_end) await enviar("subscription.canceled", a);
      return json(res, 200, a);
    }

    // ── Portal e avisos ──────────────────────────────────────────────────
    if (metodo === "POST" && p === "/customer-sessions/") {
      const c = clientes.get(String(corpo?.customer_id ?? ""));
      if (!c) return invalido(res, "customer_id", "cliente inexistente");
      const volta = typeof corpo?.return_url === "string" ? `?volta=${encodeURIComponent(corpo.return_url)}` : "";
      return json(res, 201, { token: `polar_cst_${randomBytes(12).toString("hex")}`, customer_portal_url: `${baseAtual()}/polar-portal/${c.id}${volta}` });
    }
    if (metodo === "GET" && p === "/webhooks/endpoints") return json(res, 200, lista(endpoints.map(objEndpoint)));
    if (metodo === "POST" && p === "/webhooks/endpoints") {
      const eventos = Array.isArray(corpo?.events) ? (corpo.events as string[]) : [];
      if (typeof corpo?.url !== "string" || eventos.length === 0) return invalido(res, "url", "url e events obrigatórios");
      if (corpo?.format !== "raw") return invalido(res, "format", "o adaptador recebe raw");
      if (corpo?.api_version !== VERSAO) return invalido(res, "api_version", `esperado ${VERSAO}`);
      const desconhecido = eventos.find((e) => !EVENTOS_CONHECIDOS.has(e));
      if (desconhecido) return invalido(res, "events", `evento desconhecido: ${desconhecido}`);
      const e: EndpointPolar = {
        id: randomUUID(), url: corpo.url, name: String(corpo?.name ?? ""), events: eventos, api_version: VERSAO,
        secret: `whsec_${randomBytes(24).toString("base64")}`,
      };
      endpoints.push(e);
      return json(res, 201, objEndpoint(e));
    }
    achado = /^\/webhooks\/endpoints\/([0-9a-f-]{36})$/.exec(p);
    if (metodo === "DELETE" && achado) {
      const antes = endpoints.length;
      endpoints = endpoints.filter((e) => e.id !== achado?.[1]);
      if (endpoints.length === antes) return naoAchou(res);
      res.writeHead(204);
      res.end();
      return;
    }
    return json(res, 404, { error: "ResourceNotFound", detail: `rota desconhecida do dublê: ${metodo} ${p}` });
  }

  async function paginaHumana(req: IncomingMessage, res: ServerResponse, url: URL, bruto: string): Promise<void> {
    let achado = /^\/polar-checkout\/([0-9a-f-]{36})(\/pagar)?$/.exec(url.pathname);
    if (achado) {
      const c = checkouts.get(achado[1] ?? "");
      if (!c) return pagina(res, 404, "Checkout não encontrado", "");
      if (req.method === "POST" && achado[2]) {
        if (c.status !== "open") return pagina(res, 409, "Checkout encerrado", `<p>Status: ${escapar(c.status)}</p>`);
        const enviado = new URLSearchParams(bruto).get("email");
        await pagarCheckout(c, enviado);
        res.writeHead(303, { location: c.success_url });
        res.end();
        return;
      }
      const produto = produtos.get(c.product_id);
      const teste = c.trial_dias > 0 ? `<p>${c.trial_dias} dias grátis, depois ${dolares(c.valor)}.</p>` : `<p>${dolares(c.valor)}</p>`;
      return pagina(res, 200, "Checkout de teste do Polar",
        `<p>${escapar(produto?.name ?? "")}</p>${teste}<form method="post" action="/polar-checkout/${c.id}/pagar">${c.customer_id === null ? '<label>E-mail <input type="email" name="email" required></label>' : ""}<button type="submit">Pagar com cartão de teste do Polar</button></form>`);
    }
    achado = /^\/polar-portal\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (achado) {
      const volta = url.searchParams.get("volta");
      return pagina(res, 200, "Portal do cliente do Polar",
        `<p>Trocar cartão e ver pedidos.</p>${volta ? `<p><a href="${escapar(volta)}">Voltar ao sistema</a></p>` : ""}`);
    }
    return pagina(res, 404, "Não encontrado", "<p>Rota desconhecida do dublê do Polar.</p>");
  }

  const controle: DublePolar = {
    chamadas,
    avisos,
    urlDoWebhook: () => endpoints.at(-1)?.url ?? null,
    segredoDoWebhook: () => endpoints.at(-1)?.secret ?? null,
    eventosDoWebhook: () => endpoints.at(-1)?.events ?? [],
    quantosWebhooks: () => endpoints.length,
    clientePorEmail: (email) => [...clientes.values()].find((c) => c.email === email)?.id ?? null,
    clienteDaOrg: (orgId) => [...clientes.values()].find((c) => c.external_id === orgId)?.id ?? null,
    produtosDoPlano: (planoId) =>
      [...produtos.values()]
        .filter((x) => x.metadata.plano_id === planoId)
        .map((x) => ({ id: x.id, name: x.name, visibility: x.visibility, preco: precoEmVigor(x)?.price_amount ?? 0, moeda: precoEmVigor(x)?.price_currency ?? "" })),
    assinaturasDe,
    async cobrarAgora(cliente) {
      const a = assinaturasDe(cliente).find((x) => x.status === "trialing" || x.status === "active");
      if (!a) throw new Error(`cliente ${cliente} sem assinatura viva no dublê do Polar`);
      const produto = produtos.get(a.product_id);
      const periodo = (produto?.recurring_interval === "year" ? 365 : 30) * DIA_MS;
      const agora = Date.now();
      a.status = "active";
      a.trial_end = null;
      a.current_period_start = iso(agora);
      a.current_period_end = iso(agora + periodo);
      const o: PedidoPolar = { id: randomUUID(), customer_id: cliente, subscription_id: a.id, total_amount: a.amount, paid: true, created_at: iso(agora) };
      pedidos.set(o.id, o);
      await enviar("subscription.active", a);
      await enviar("order.paid", objPedido(o));
    },
    async enviarAvisoForjado(cliente) {
      const e = endpoints.at(-1);
      if (!e) throw new Error("sem aviso cadastrado no dublê do Polar");
      const id = `msg_${randomBytes(12).toString("hex")}`;
      const ts = Math.floor(Date.now() / 1000);
      const corpo = JSON.stringify({ type: "order.paid", timestamp: iso(Date.now()), data: { id: randomUUID(), customer_id: cliente, paid: true, total_amount: 1 } });
      const r = await fetch(e.url, {
        method: "POST",
        body: corpo,
        headers: {
          "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(ts),
          "webhook-signature": assinarAvisoPolar(`whsec_${randomBytes(24).toString("base64")}`, id, ts, corpo),
        },
      });
      return r.status;
    },
  };

  return { api, pagina: paginaHumana, controle };
}
