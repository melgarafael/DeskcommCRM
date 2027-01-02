/**
 * O ADAPTADOR DO POLAR (polar.sh) da cobrança do revendedor — o quarto provedor
 * no contrato de `./contrato.ts`, ao lado de Stripe, Asaas e Efi.
 *
 * O Polar é "merchant of record": cobra o cartão em dólar (e outras moedas),
 * recolhe imposto e repassa ao revendedor — inclusive fora do Brasil, onde
 * Asaas e Efi não chegam. Sem SDK: `fetch` + `node:crypto`, como os outros.
 *
 * Regras, cada uma com caso em polar.test.ts:
 * - A credencial é `teste:<token>` ou `producao:<token>`, com o token de
 *   ORGANIZAÇÃO (`polar_oat_`). O Polar não marca o ambiente no token (sandbox e
 *   produção são contas separadas com o mesmo prefixo), então quem diz o modo é a
 *   tela, como no Efi. O modo escolhe a base: sandbox-api.polar.sh ou api.polar.sh.
 * - O token vai SÓ no `Authorization`: nunca em URL, log, erro, audit ou Sentry.
 *   `ErroDoProvedor` leva o status e o `error` do Polar (identificador), nunca o
 *   `detail`, que é texto livre.
 * - A versão da API é fixada no `Polar-Version`: sem ele vale a "Current" do dia,
 *   que muda sem aviso.
 * - Sem chave de idempotência (o Polar não documenta uma): POST só se repete em
 *   429, que não foi processado. GET/PATCH/DELETE se repetem em 429, 5xx e rede.
 * - Toda resposta passa por Zod lendo só o que é usado; forma inesperada vira
 *   `ErroDoProvedor(200, "resposta_invalida")`.
 * - O aviso é Standard Webhooks (`webhook-id`, `webhook-timestamp`,
 *   `webhook-signature: v1,<base64>`); o corpo NÃO traz id de evento, então o id
 *   do ponteiro é o `webhook-id`.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { MOEDAS_DO_POLAR } from "@/lib/cobranca/vocabulario";
import { logger } from "@/lib/logger";

import {
  type CompraDiretaDoProvedor,
  ErroDoProvedor,
  type AdaptadorDeCobranca,
  type Modo,
  type PlanoParaProvedor,
  type SinalDoWebhook,
  type Situacao,
  type WebhookPreparado,
} from "./contrato";

/** As bases oficiais. Qual vale sai do MODO que a credencial declara. */
export const POLAR_API_BASE = {
  producao: "https://api.polar.sh/v1",
  teste: "https://sandbox-api.polar.sh/v1",
} as const satisfies Record<Modo, string>;

/**
 * A versão fixada (polar.sh/docs/api-reference/versioning, lido em 21/12/2026):
 * versão desconhecida responde 404, então trocar a constante se prova contra o
 * sandbox antes de ir para produção. Também é a versão do aviso (`api_version`).
 */
export const POLAR_VERSION = "2026-10";

const TENTATIVAS = 3;
const ESPERA_MAXIMA_MS = 5_000;
const TEMPO_LIMITE_MS = 20_000;
const DIA_MS = 86_400_000;
const HOSTS_DE_LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** `teste:`/`producao:` + o token de organização. O token pessoal (`polar_pat_`) não serve: ele alcança todas as organizações da pessoa. */
const CREDENCIAL = /^(teste|producao):(polar_oat_[A-Za-z0-9_-]{16,256})$/;
/** Código do provedor só sai do adaptador se for identificador: nada de texto livre. */
const CODIGO_SEGURO = /^[A-Za-z0-9_.:-]{1,80}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UUID = z.string().uuid();

/** Recusas de NEGÓCIO que o Polar devolve com 403: não são credencial ruim. */
const RECUSAS_403 = new Set([
  "AlreadyCanceledSubscription",
  "InactiveSubscription",
  "PaymentNotReady",
  "CheckoutForbiddenError",
  "NotPermitted",
]);

export interface CredencialDoPolar {
  readonly modo: Modo;
  readonly token: string;
}

export interface DependenciasDoPolar {
  /** A credencial em claro, lida A CADA chamada (a tela pode trocá-la). `null` = não configurada. */
  lerChave: () => Promise<string | null>;
  fetch?: typeof fetch;
  /** Só loopback (o dublê de bancada), e então só credencial de teste. Outra base lança na construção. */
  baseUrl?: string;
  esperar?: (ms: number) => Promise<void>;
  agora?: () => Date;
  /** `marcaDaInstalacao(NEXT_PUBLIC_APP_URL)`: marca produtos e o aviso desta instalação. */
  marca: string;
}

/** Abre a credencial. Nunca loga nada: o que sai daqui é usado e descartado. */
export function credencialDoPolar(chave: string): CredencialDoPolar | null {
  const m = CREDENCIAL.exec(chave.trim());
  if (!m) return null;
  return { modo: m[1] === "producao" ? "producao" : "teste", token: m[2]! };
}

/**
 * O idioma da empresa → a língua do checkout do Polar (ele fala es, pt, pt-PT, en e
 * outras que não servimos). `null` = não mandar: o Polar escolhe pelo navegador.
 * O Polar guarda a língua no cliente depois do checkout, e o portal a reusa.
 */
export function localeDoPolar(idioma: string | null | undefined): string | null {
  const tag = (idioma ?? "").trim().toLowerCase();
  if (tag.startsWith("es")) return "es";
  if (tag === "pt-pt") return "pt-PT";
  if (tag.startsWith("pt")) return "pt";
  if (tag.startsWith("en")) return "en";
  return null;
}

/** `teste`/`producao` pelo prefixo da tela; `null` = não é credencial do Polar nesse formato. */
export function modoDaChavePolar(chave: string): Modo | null {
  return credencialDoPolar(chave)?.modo ?? null;
}

const corpoDeErro = z.object({ error: z.string().optional() });

/** Status HTTP + `error` do Polar → `ErroDoProvedor`. Nunca o `detail`. */
export function erroDoPolar(status: number, corpo: unknown): ErroDoProvedor {
  const lido = corpoDeErro.safeParse(corpo);
  const bruto = lido.success ? lido.data.error : undefined;
  const codigo = bruto !== undefined && CODIGO_SEGURO.test(bruto) ? bruto : undefined;
  if (status === 401) return new ErroDoProvedor(401, "chave_invalida", false, true);
  if (status === 403) {
    return codigo !== undefined && RECUSAS_403.has(codigo)
      ? new ErroDoProvedor(403, codigo, false)
      : new ErroDoProvedor(403, codigo ?? "sem_permissao", false, true);
  }
  // `resource_missing` é o código que a Conexão já sabe explicar (mesmo da Stripe).
  if (status === 404) return new ErroDoProvedor(404, "resource_missing", false);
  if (status === 409) return new ErroDoProvedor(409, codigo ?? "conflito", codigo === "SubscriptionLocked");
  if (status === 422) return new ErroDoProvedor(422, codigo ?? "validacao", false);
  if (status === 429) return new ErroDoProvedor(429, "rate_limit", true);
  if (status >= 500) return new ErroDoProvedor(status, codigo ?? "provedor_fora", true);
  return new ErroDoProvedor(status, codigo ?? "recusado", false);
}

function espera(tentativa: number, retryAfter: string | null): number {
  const pedida = retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : 500 * 2 ** (tentativa - 1);
  return Math.min(pedida, ESPERA_MAXIMA_MS);
}

function ler<T>(schema: z.ZodType<T>, dados: unknown): T {
  const lido = schema.safeParse(dados);
  if (!lido.success) throw new ErroDoProvedor(200, "resposta_invalida", false);
  return lido.data;
}

const listaDe = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });
const metadados = z.record(z.string(), z.unknown()).nullish();

const clienteDoPolar = z.object({
  id: z.string().min(1),
  external_id: z.string().nullish(),
  deleted_at: z.string().nullish(),
  billing_address: z.object({ country: z.string().nullish() }).nullish(),
});

/**
 * Os produtos nascem com o imposto «por país» do Polar (`tax_behavior: location`):
 * nestes três ele é somado ao preço; nos demais já vem dentro. Fonte (26/12/2026):
 * docs/features/tax-inclusive-pricing.mdx, no repositório `polarsource/polar`.
 */
const PAISES_COM_IMPOSTO_POR_FORA = new Set(["US", "CA", "IN"]);

const precoDoPolar = z.object({
  amount_type: z.string(),
  is_archived: z.boolean(),
  price_currency: z.string().nullish(),
  price_amount: z.number().int().nullish(),
});
const produtoDoPolar = z.object({
  id: z.string().min(1),
  name: z.string(),
  recurring_interval: z.string().nullish(),
  is_archived: z.boolean(),
  metadata: metadados,
  prices: z.array(precoDoPolar),
});
type ProdutoDoPolar = z.infer<typeof produtoDoPolar>;

const checkoutDoPolar = z.object({
  id: z.string().min(1),
  url: z.string(),
  expires_at: z.string(),
  status: z.string(),
});

const compraDoPolar = checkoutDoPolar.extend({
  metadata: metadados,
  customer_id: z.string().nullish(),
  customer_email: z.string().nullish(),
  customer_name: z.string().nullish(),
  customer_billing_address: z.object({ country: z.string().nullish() }).nullish(),
});

const assinaturaDoPolar = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.string(),
  amount: z.number().int().nullish(),
  current_period_start: z.string().nullish(),
  current_period_end: z.string().nullish(),
  trial_end: z.string().nullish(),
  cancel_at_period_end: z.boolean(),
  ends_at: z.string().nullish(),
  ended_at: z.string().nullish(),
  past_due_at: z.string().nullish(),
  pending_update: z.object({ product_id: z.string().nullish() }).nullish(),
});
type AssinaturaDoPolar = z.infer<typeof assinaturaDoPolar>;

const pedidoDoPolar = z.object({
  id: z.string(),
  created_at: z.string(),
  paid: z.boolean(),
  total_amount: z.number(),
  subscription_id: z.string().nullish(),
});
type PedidoDoPolar = z.infer<typeof pedidoDoPolar>;

const endpointDoPolar = z.object({ id: z.string(), url: z.string(), name: z.string().nullish() });
const endpointCriado = z.object({ id: z.string(), secret: z.string().min(8) });

/**
 * Terminais: a assinatura acabou e não cobra mais. `unpaid` e `incomplete_expired`
 * o Polar manda tratar como encerradas. `trial_ended` (teste que acabou SEM cartão)
 * também entra: o cliente perde o acesso na hora, e contá-la como viva faria quem
 * assina de novo aparecer com DUAS assinaturas nos 14 dias até o Polar revogá-la.
 */
const TERMINAIS = new Set(["canceled", "incomplete_expired", "unpaid", "trial_ended"]);
/** Com o 1º pagamento confirmado. `trialing` e `incomplete` ficam fora. */
const COM_PAGAMENTO = new Set(["active", "past_due", "paused"]);
/** `past_due`: a renovação falhou e o Polar está tentando de novo. */
const EM_ATRASO = new Set(["past_due", "paused"]);

/** Os avisos que acordam a leitura. `checkout.updated` cobre o ajuste proporcional pago. */
export const EVENTOS_DO_WEBHOOK_POLAR = [
  "checkout.updated",
  "order.paid",
  "subscription.created",
  "subscription.updated",
  "subscription.active",
  "subscription.canceled",
  "subscription.uncanceled",
  "subscription.revoked",
  "subscription.past_due",
  "subscription.paused",
  "subscription.resumed",
] as const;

/** Janela da assinatura do aviso, nos DOIS sentidos: o relógio da VPS pode estar atrás. */
export const TOLERANCIA_DO_WEBHOOK_S = 300;

/**
 * As chaves que o segredo pode significar. O segredo `whsec_` de endpoint criado
 * desde 08/09/2026 é Standard Webhooks (base64 depois do prefixo); o de antes
 * assina com os bytes UTF-8 do segredo inteiro. Conferir as duas não afrouxa nada:
 * as duas derivam do MESMO segredo, que só o Polar e o banco conhecem.
 */
export function chavesDoSegredo(segredo: string): Buffer[] {
  const chaves: Buffer[] = [];
  const semPrefixo = segredo.startsWith("whsec_") ? segredo.slice("whsec_".length) : segredo;
  if (BASE64.test(semPrefixo)) {
    const decodificada = Buffer.from(semPrefixo, "base64");
    if (decodificada.length >= 16) chaves.push(decodificada);
  }
  chaves.push(Buffer.from(segredo, "utf8"));
  return chaves;
}

const eventoDoPolar = z.object({
  type: z.string().min(1),
  data: z.object({
    id: z.string().nullish(),
    customer_id: z.string().nullish(),
    customer: z.object({ id: z.string() }).nullish(),
    checkout_id: z.string().nullish(),
    metadata: metadados.catch(null),
  }),
});

/**
 * `webhook-signature: v1,<base64> [v1,<base64>…]` = HMAC-SHA256(chave,
 * `${webhook-id}.${webhook-timestamp}.${corpoCru}`). Confere CADA assinatura
 * contra cada chave, sem atalho. Devolve só ponteiros e `null` para tudo que não
 * for aviso assinado. Nunca lança.
 */
export function verificarWebhookPolar(corpoCru: string, headers: Headers, segredo: string, agora: Date): SinalDoWebhook | null {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const cabecalho = headers.get("webhook-signature");
  if (!id || !ts || !cabecalho || !segredo) return null;
  if (!CODIGO_SEGURO.test(id) || !/^\d{1,12}$/.test(ts)) return null;
  // Falha fechada: com `agora` inválido (NaN) a comparação daria false e pularia a janela.
  if (!(Math.abs(agora.getTime() / 1000 - Number(ts)) <= TOLERANCIA_DO_WEBHOOK_S)) return null;
  const assinaturas = cabecalho
    .split(" ")
    .map((p) => p.trim())
    .filter((p) => p.startsWith("v1,"))
    .map((p) => p.slice(3))
    .filter((b) => BASE64.test(b))
    .map((b) => Buffer.from(b, "base64"))
    .filter((b) => b.length === 32);
  if (assinaturas.length === 0) return null;
  const conteudo = `${id}.${ts}.${corpoCru}`;
  let valida = false;
  for (const chave of chavesDoSegredo(segredo)) {
    const esperada = createHmac("sha256", chave).update(conteudo, "utf8").digest();
    for (const a of assinaturas) if (timingSafeEqual(a, esperada)) valida = true;
  }
  if (!valida) return null;
  let json: unknown;
  try {
    json = JSON.parse(corpoCru);
  } catch {
    return null;
  }
  const evento = eventoDoPolar.safeParse(json);
  if (!evento.success) return null;
  const dados = evento.data.data;
  const cliente = dados.customer_id ?? dados.customer?.id ?? (evento.data.type.startsWith("customer.") ? (dados.id ?? null) : null);
  // O Polar copia o metadata do checkout para a assinatura e o pedido (medido no sandbox em 22/12/2026).
  const compra = dados.metadata?.compra_direta === "1"
    ? (evento.data.type.startsWith("checkout.") ? dados.id : dados.checkout_id) ?? null
    : null;
  return { eventoId: id, tipo: evento.data.type, clienteRef: cliente, ...(compra ? { compraDiretaRef: compra } : {}) };
}

const emData = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms);
};

/** A fatura paga MAIS RECENTE é de uma assinatura já terminal, e foi paga depois do fim dela. */
function pagouAssinaturaEncerrada(pagos: PedidoDoPolar[], assinaturas: AssinaturaDoPolar[]): boolean {
  const ultimo = [...pagos].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const dona = assinaturas.find((s) => s.id === ultimo?.subscription_id);
  const fim = emData(dona?.ended_at);
  const pagoEm = emData(ultimo?.created_at);
  return dona !== undefined && TERMINAIS.has(dona.status) && fim !== null && pagoEm !== null && pagoEm > fim;
}

function intervaloDoPolar(plano: PlanoParaProvedor): "month" | "year" {
  return plano.intervalo === "ano" ? "year" : "month";
}

/** A guarda do último passo (como Asaas e Efi): a rota de planos já recusa, isto pega o plano antigo. */
function moedaAceita(plano: PlanoParaProvedor): void {
  if (!MOEDAS_DO_POLAR.includes(plano.moeda)) throw new ErroDoProvedor(null, "moeda_nao_suportada", false);
}

function precoFixo(plano: PlanoParaProvedor) {
  moedaAceita(plano);
  return { amount_type: "fixed", price_currency: plano.moeda.toLowerCase(), price_amount: plano.precoCents };
}

export function criarAdaptadorPolar(dep: DependenciasDoPolar): AdaptadorDeCobranca {
  if (dep.baseUrl !== undefined) {
    const ok = URL.canParse(dep.baseUrl) && HOSTS_DE_LOOPBACK.has(new URL(dep.baseUrl).hostname);
    if (!ok) throw new Error("base da API do Polar recusada: só a oficial ou loopback");
  }
  const buscar = dep.fetch ?? fetch;
  const esperar = dep.esperar ?? ((ms: number) => new Promise<void>((pronto) => setTimeout(pronto, ms)));
  const agora = dep.agora ?? (() => new Date());
  const deBancada = dep.baseUrl !== undefined;
  const marcaDoAviso = `Cobrança do revendedor · ${dep.marca}`;

  async function credencial(): Promise<{ c: CredencialDoPolar; base: string }> {
    const chave = await dep.lerChave();
    const c = chave === null ? null : credencialDoPolar(chave);
    if (c === null) throw new ErroDoProvedor(null, "sem_chave", false, true);
    if (dep.baseUrl === undefined) return { c, base: POLAR_API_BASE[c.modo] };
    if (c.modo === "producao") throw new ErroDoProvedor(null, "chave_real_fora_do_polar", false, true);
    return { c, base: dep.baseUrl.replace(/\/+$/, "") };
  }

  async function chamar(metodo: "GET" | "POST" | "PATCH" | "DELETE", caminho: string, corpo?: Record<string, unknown>): Promise<unknown> {
    const { c, base } = await credencial();
    const headers: Record<string, string> = {
      authorization: `Bearer ${c.token}`,
      "polar-version": POLAR_VERSION,
      accept: "application/json",
    };
    let body: string | undefined;
    if (corpo !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(corpo);
    }
    for (let tentativa = 1; ; tentativa += 1) {
      let erro: ErroDoProvedor;
      let retryAfter: string | null = null;
      try {
        const r = await buscar(`${base}${caminho}`, {
          method: metodo,
          headers,
          body,
          cache: "no-store",
          signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
        });
        if (r.ok) {
          if (r.status === 204) return null;
          return await r.json().catch(() => {
            throw new ErroDoProvedor(r.status, "resposta_invalida", false);
          });
        }
        erro = erroDoPolar(r.status, await r.json().catch(() => null));
        retryAfter = r.headers.get("retry-after");
      } catch (e) {
        if (e instanceof ErroDoProvedor) throw e;
        erro = new ErroDoProvedor(null, "sem_resposta", true);
      }
      // POST sem idempotência: só o 429 garante que nada foi feito.
      const repetivel = metodo === "POST" ? erro.status === 429 : erro.transitorio;
      if (!(tentativa < TENTATIVAS && repetivel)) throw erro;
      logger.warn("cobranca.polar.nova_tentativa", { status: erro.status, codigo: erro.codigo, tentativa });
      await esperar(espera(tentativa, retryAfter));
    }
  }

  async function testarChave(opcoes?: { modoExigido?: Modo }): ReturnType<AdaptadorDeCobranca["testarChave"]> {
    const chave = await dep.lerChave();
    const c = chave === null ? null : credencialDoPolar(chave);
    if (c === null) return { ok: false, motivo: "chave_invalida" };
    const outroModo = opcoes?.modoExigido !== undefined && opcoes.modoExigido !== c.modo;
    if (outroModo || (c.modo === "producao" && deBancada)) return { ok: false, motivo: "modo_divergente", modo: c.modo };
    try {
      // `customers` é o que a cobrança mais usa; o token sem o escopo leva 403 aqui, antes de gravar.
      ler(listaDe(z.unknown()), await chamar("GET", "/customers/?limit=1"));
      return { ok: true, modo: c.modo };
    } catch (e) {
      if (!(e instanceof ErroDoProvedor)) throw e;
      if (e.status === 401) return { ok: false, motivo: "chave_invalida" };
      if (e.status === 403) return { ok: false, motivo: "sem_permissao" };
      return { ok: false, motivo: "provedor_fora" };
    }
  }

  /** Link que vira href ou redirect: só https (http só com a base de bancada em loopback). */
  function linkSeguro(u: string | null | undefined): string | null {
    if (!u || !URL.canParse(u)) return null;
    const esquema = new URL(u).protocol;
    if (esquema === "https:" || (esquema === "http:" && deBancada)) return u;
    logger.warn("cobranca.link_invalido", { esquema });
    return null;
  }

  const ehDestaInstalacao = (p: ProdutoDoPolar) => p.metadata?.cobranca_do_revendedor === dep.marca;

  /**
   * Um produto PRIVADO por plano e intervalo, achado pela marca da instalação
   * (sem id guardado). Preço ou nome que mudaram no plano são regravados no
   * produto: o Polar arquiva o preço velho, e quem já assina segue nele até a
   * troca de plano. Privado = só se compra pelo link que este sistema cria.
   * ponytail: dois cliques simultâneos no 1º Assinar de um plano podem criar dois
   * produtos; o próximo achado usa o mais recente, e o outro fica sem uso.
   */
  async function garantirProduto(plano: PlanoParaProvedor): Promise<string> {
    const planoId = UUID.parse(plano.id);
    const intervalo = intervaloDoPolar(plano);
    const consulta = new URLSearchParams({
      "metadata[plano_id]": planoId,
      "metadata[cobranca_do_revendedor]": dep.marca,
      is_archived: "false",
      limit: "10",
    });
    const achados = ler(listaDe(produtoDoPolar), await chamar("GET", `/products/?${consulta}`)).items;
    const preco = precoFixo(plano);
    const produto = achados.find((p) => ehDestaInstalacao(p) && !p.is_archived && p.recurring_interval === intervalo);
    if (!produto) {
      return ler(
        produtoDoPolar,
        await chamar("POST", "/products/", {
          name: plano.nome,
          visibility: "private",
          recurring_interval: intervalo,
          prices: [preco],
          metadata: { plano_id: planoId, intervalo: plano.intervalo, cobranca_do_revendedor: dep.marca },
        }),
      ).id;
    }
    const precoEmVigor = produto.prices.some(
      (p) => !p.is_archived && p.amount_type === "fixed" && p.price_currency === preco.price_currency && p.price_amount === preco.price_amount,
    );
    if (produto.name !== plano.nome || !precoEmVigor) {
      await chamar("PATCH", `/products/${encodeURIComponent(produto.id)}`, { name: plano.nome, prices: [preco] });
    }
    return produto.id;
  }

  /** O produto avulso do ajuste proporcional, um por instalação e moeda; o valor vai no checkout. */
  async function garantirProdutoDoAjuste(plano: PlanoParaProvedor, valorCents: number): Promise<string> {
    const moeda = plano.moeda.toLowerCase();
    const consulta = new URLSearchParams({
      "metadata[tipo]": "ajuste_proporcional",
      "metadata[moeda]": moeda,
      "metadata[cobranca_do_revendedor]": dep.marca,
      is_archived: "false",
      limit: "10",
    });
    const achado = ler(listaDe(produtoDoPolar), await chamar("GET", `/products/?${consulta}`)).items.find(
      (p) => ehDestaInstalacao(p) && !p.is_archived && !p.recurring_interval,
    );
    if (achado) return achado.id;
    return ler(
      produtoDoPolar,
      await chamar("POST", "/products/", {
        name: "Ajuste proporcional de plano",
        visibility: "private",
        prices: [{ amount_type: "fixed", price_currency: moeda, price_amount: valorCents }],
        metadata: { tipo: "ajuste_proporcional", moeda, cobranca_do_revendedor: dep.marca },
      }),
    ).id;
  }

  async function clientePorExterno(orgId: string): Promise<string | null> {
    try {
      const c = ler(clienteDoPolar, await chamar("GET", `/customers/external/${encodeURIComponent(orgId)}`));
      return c.deleted_at ? null : c.id;
    } catch (e) {
      if (e instanceof ErroDoProvedor && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Um cliente por EMPRESA, ligado pelo `external_id` = id da organização (único
   * na conta do Polar). O e-mail também é único na conta: se a mesma pessoa é dona
   * de duas empresas, a 2ª cai no 422. Então o cliente com esse e-mail é ADOTADO
   * só se ainda não tem `external_id`; se é de outra empresa, a recusa sobe.
   */
  async function garantirCliente(org: Parameters<AdaptadorDeCobranca["garantirCliente"]>[0]): Promise<string> {
    const orgId = UUID.parse(org.id);
    const existente = await clientePorExterno(orgId);
    if (existente) return existente;
    try {
      return ler(
        clienteDoPolar,
        await chamar("POST", "/customers/", {
          email: org.email,
          name: org.nome,
          external_id: orgId,
          metadata: { organization_id: orgId },
        }),
      ).id;
    } catch (e) {
      if (!(e instanceof ErroDoProvedor) || e.status !== 422) throw e;
    }
    // O 422 pode ser o external_id criado por um clique anterior que não viu a resposta.
    const criadoAntes = await clientePorExterno(orgId);
    if (criadoAntes) return criadoAntes;
    const consulta = new URLSearchParams({ email: org.email, limit: "1" });
    const doEmail = ler(listaDe(clienteDoPolar), await chamar("GET", `/customers/?${consulta}`)).items[0];
    // 422 sem cliente com o external_id nem com o e-mail: o que sobra é o próprio e-mail
    // (o Polar recusa domínio que não recebe mensagem — medido no sandbox em 21/12/2026).
    if (!doEmail || doEmail.deleted_at) throw new ErroDoProvedor(422, "email_recusado", false);
    if (doEmail.external_id && doEmail.external_id !== orgId) throw new ErroDoProvedor(422, "email_de_outra_empresa", false);
    if (!doEmail.external_id) {
      await chamar("PATCH", `/customers/${encodeURIComponent(doEmail.id)}`, { external_id: orgId, metadata: { organization_id: orgId } });
    }
    return doEmail.id;
  }

  async function iniciarAssinatura(
    p: Parameters<AdaptadorDeCobranca["iniciarAssinatura"]>[0],
  ): ReturnType<AdaptadorDeCobranca["iniciarAssinatura"]> {
    const orgId = UUID.parse(p.orgId);
    const produto = await garantirProduto(p.plano);
    // O teste do Polar é contado em DIAS e começa no PAGAMENTO. Para cima: o plano de
    // 7 dias com o link gerado logo depois chegava ao Polar como 6 (6,9999 dias; o
    // dono viu "6 dias grátis" em 21/12/2026). O que sobra é menos de um dia, e com
    // assinatura no provedor quem decide o fim do teste é o Polar (estadoDaLeitura),
    // então não há cobrança antes do prometido nem empresa suspensa no meio.
    const dias = p.trialAte === null ? 0 : Math.ceil((p.trialAte.getTime() - agora().getTime()) / DIA_MS);
    const locale = localeDoPolar(p.idioma);
    const sucesso = new URL(p.urlDeVolta);
    sucesso.searchParams.set("voltou", "1");
    const checkout = ler(
      checkoutDoPolar,
      await chamar("POST", "/checkouts/", {
        products: [produto],
        customer_id: p.clienteRef,
        success_url: sucesso.toString(),
        return_url: p.urlDeVolta,
        metadata: { organization_id: orgId, plano_id: p.plano.id },
        allow_trial: dias >= 1,
        ...(dias >= 1 ? { trial_interval: "day", trial_interval_count: dias } : {}),
        // Só vale com "Localized Checkout" ligado na organização do Polar; desligado, o Polar fica em inglês.
        ...(locale ? { locale } : {}),
      }),
    );
    const url = linkSeguro(checkout.url);
    const expiraEm = emData(checkout.expires_at);
    if (url === null) throw new ErroDoProvedor(200, "resposta_invalida", false);
    // A assinatura só nasce depois do pagamento: sem ref aqui. A SESSÃO fica (#2609).
    return { url, expiraEm, assinaturaRef: null, sessaoId: checkout.id };
  }

  /**
   * Pagar primeiro, ganhar a conta depois: checkout sem cliente. `{CHECKOUT_ID}` é
   * trocado pelo próprio Polar — vai cru, porque codificado (`%7B`) ele não troca.
   */
  const compraDireta: CompraDiretaDoProvedor = {
    async iniciar(p) {
      const produto = await garantirProduto(p.plano);
      const locale = localeDoPolar(p.idioma);
      const checkout = ler(
        checkoutDoPolar,
        await chamar("POST", "/checkouts/", {
          products: [produto],
          success_url: `${p.urlDeVolta}?checkout_id={CHECKOUT_ID}`,
          metadata: {
            // Primeiro, para nunca passar por cima das chaves que a volta e o webhook leem.
            ...p.rastro,
            compra_direta: "1",
            plano_id: p.plano.id,
            cobranca_do_revendedor: dep.marca,
            ...(p.idioma ? { idioma: p.idioma } : {}),
          },
          allow_trial: p.trialDias >= 1,
          ...(p.trialDias >= 1 ? { trial_interval: "day", trial_interval_count: p.trialDias } : {}),
          ...(locale ? { locale } : {}),
          // Só para o Polar abrir o checkout no país de quem compra.
          ...(p.ip ? { customer_ip_address: p.ip } : {}),
        }),
      );
      const url = linkSeguro(checkout.url);
      if (url === null) throw new ErroDoProvedor(200, "resposta_invalida", false);
      return { url };
    },
    async ler(checkoutRef) {
      if (!UUID.safeParse(checkoutRef).success) return null;
      let c: z.infer<typeof compraDoPolar>;
      try {
        c = ler(compraDoPolar, await chamar("GET", `/checkouts/${checkoutRef}`));
      } catch (e) {
        if (e instanceof ErroDoProvedor && e.status === 404) return null;
        throw e;
      }
      const m = c.metadata ?? {};
      const planoId = UUID.safeParse(m.plano_id);
      if (m.compra_direta !== "1" || m.cobranca_do_revendedor !== dep.marca || !planoId.success) return null;
      const situacao = c.status === "succeeded" ? "paga" : c.status === "open" || c.status === "confirmed" ? "pendente" : "encerrada";
      const clienteRef = c.customer_id ?? null;
      const cliente = situacao === "paga" && clienteRef !== null
        ? ler(clienteDoPolar, await chamar("GET", `/customers/${encodeURIComponent(clienteRef)}`))
        : null;
      return {
        situacao,
        planoId: planoId.data,
        idioma: typeof m.idioma === "string" ? m.idioma : null,
        clienteRef,
        email: c.customer_email ?? null,
        nome: c.customer_name ?? null,
        pais: c.customer_billing_address?.country ?? null,
        organizacao: cliente?.external_id ?? null,
      };
    },
    async vincular(clienteRef, orgId) {
      await chamar("PATCH", `/customers/${encodeURIComponent(clienteRef)}`, {
        external_id: UUID.parse(orgId),
        metadata: { organization_id: orgId },
      });
    },
  };

  async function iniciarAjusteProporcional(p: Parameters<AdaptadorDeCobranca["iniciarAjusteProporcional"]>[0]) {
    const orgId = UUID.parse(p.orgId);
    moedaAceita(p.plano);
    const produto = await garantirProdutoDoAjuste(p.plano, p.valorCents);
    const sucesso = new URL(p.urlDeVolta);
    sucesso.searchParams.set("voltou", "1");
    const checkout = ler(
      checkoutDoPolar,
      await chamar("POST", "/checkouts/", {
        products: [produto],
        // Preço avulso desta cobrança: o produto do ajuste é um só, o valor muda a cada troca.
        prices: { [produto]: [{ amount_type: "fixed", price_currency: p.plano.moeda.toLowerCase(), price_amount: p.valorCents }] },
        customer_id: p.clienteRef,
        success_url: sucesso.toString(),
        return_url: p.urlDeVolta,
        metadata: { organization_id: orgId, plano_id: p.plano.id, tipo: "ajuste_proporcional", chave: p.chaveIdempotencia.slice(0, 80) },
      }),
    );
    const url = linkSeguro(checkout.url);
    if (url === null) throw new ErroDoProvedor(200, "resposta_invalida", false);
    return { pagamentoRef: checkout.id, url };
  }

  /** `confirmed` = o pagamento foi enviado e está processando: ainda pode virar pago. */
  async function lerPagamentoProporcional(pagamentoRef: string): Promise<"pendente" | "pago" | "encerrado"> {
    const checkout = ler(checkoutDoPolar, await chamar("GET", `/checkouts/${encodeURIComponent(pagamentoRef)}`));
    if (checkout.status === "succeeded") return "pago";
    if (checkout.status === "open" || checkout.status === "confirmed") return "pendente";
    return "encerrado";
  }

  /**
   * O Polar NÃO tem como encerrar uma sessão de checkout pela API (nem DELETE nem
   * campo de status; ela expira sozinha 24 h depois de criada). Fingir sucesso
   * deixaria vivo um link com o preço velho, que é o que #2609 proíbe: recusa
   * não transitória, e a troca responde "conclua o pagamento ou aguarde o link expirar".
   */
  async function expirarSessao(sessaoId: string): Promise<void> {
    if (!UUID.safeParse(sessaoId).success) throw new ErroDoProvedor(422, "sessao_de_outro_provedor", false);
    let status: string;
    try {
      status = ler(checkoutDoPolar, await chamar("GET", `/checkouts/${encodeURIComponent(sessaoId)}`)).status;
    } catch (e) {
      // Sessão que não existe mais é o efeito desejado.
      if (e instanceof ErroDoProvedor && e.status === 404) return;
      throw e;
    }
    // Só a sessão MORTA conta como expirada. `open` ainda aceita pagamento,
    // `confirmed` tem um pagamento em voo e `succeeded` já virou assinatura.
    if (status !== "expired" && status !== "failed") throw new ErroDoProvedor(409, "sessao_nao_expira_no_polar", false);
  }

  async function precoDoProduto(produtoId: string): Promise<number | null> {
    const produto = ler(produtoDoPolar, await chamar("GET", `/products/${encodeURIComponent(produtoId)}`));
    return produto.prices.find((p) => !p.is_archived && p.amount_type === "fixed")?.price_amount ?? null;
  }

  // ponytail: 10 assinaturas e 10 pedidos por cliente, sem paginar. Um cliente de
  // revendedor tem 1 ou 2; paginar quando aparecer medido.
  async function lerSituacao(p: { clienteRef: string; organizacao: string }): Promise<Situacao> {
    const cliente = encodeURIComponent(p.clienteRef);
    const [assinaturas, pedidos] = await Promise.all([
      chamar("GET", `/subscriptions/?customer_id=${cliente}&limit=10`).then((d) => ler(listaDe(assinaturaDoPolar), d).items),
      chamar("GET", `/orders/?customer_id=${cliente}&limit=10`).then((d) => ler(listaDe(pedidoDoPolar), d).items),
    ]);
    const pagos = pedidos.filter((o) => o.paid && o.total_amount > 0 && o.subscription_id);
    const recentes = [...assinaturas].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const vivas = recentes.filter((s) => !TERMINAIS.has(s.status));
    const principal = vivas[0] ?? null;
    const referencia = principal ?? recentes[0] ?? null;
    const existe = principal !== null && COM_PAGAMENTO.has(principal.status);
    const emAtraso = principal !== null && EM_ATRASO.has(principal.status);
    const fimDoTeste = principal?.status === "trialing" ? emData(principal.trial_end) : null;
    const cancelaNoFim = principal !== null && (principal.cancel_at_period_end || (principal.ends_at != null && principal.ended_at == null));
    // A troca de plano fica em `pending_update` até a virada (next_period): o preço
    // que vale a partir de lá é o do produto novo, e é esse que se confere (#2609).
    const novoProduto = principal?.pending_update?.product_id ?? null;
    const precoCents = novoProduto !== null ? await precoDoProduto(novoProduto) : (principal?.amount ?? null);
    return {
      assinaturaRef: referencia?.id ?? null,
      existe,
      assinaturasVivas: vivas.length,
      cancelada: recentes.length > 0 && principal === null,
      cancelaNoFim,
      emAtraso,
      // O Polar sabe quando a assinatura entrou em atraso: é o começo da dívida.
      vencidaDesde: emAtraso ? emData(principal?.past_due_at) : null,
      proximoVencimento: existe ? emData(principal?.current_period_end) : fimDoTeste,
      periodoPagoDesde: existe ? emData(principal?.current_period_start) : null,
      jaPagou: pagos.length > 0,
      emTesteNoProvedorAte: fimDoTeste,
      pagamentoSemAssinaturaViva: pagouAssinaturaEncerrada(pagos, recentes),
      // O Polar não tem fatura avulsa para pagar: em atraso ele mesmo tenta de novo,
      // e quem deve troca o cartão no portal ("Gerenciar assinatura").
      linkDePagamento: null,
      precoCents,
      statusBruto: principal
        ? `${principal.status}${cancelaNoFim ? ":cancela_no_fim" : ""}${novoProduto ? ":troca_agendada" : ""}`
        : referencia
          ? `${referencia.status}:encerrada`
          : "sem_assinatura",
    };
  }

  /**
   * `next_period`: o produto novo entra na VIRADA do ciclo, sem cobrança nem
   * crédito proporcional — a diferença já foi cobrada pelo ajuste avulso (como
   * `proration_behavior: none` na Stripe). A data de renovação não muda.
   */
  async function trocarPlano(p: { assinaturaRef: string; plano: PlanoParaProvedor }): Promise<void> {
    const produto = await garantirProduto(p.plano);
    await chamar("PATCH", `/subscriptions/${encodeURIComponent(p.assinaturaRef)}`, {
      product_id: produto,
      proration_behavior: "next_period",
    });
  }

  async function cancelarNoFim(assinaturaRef: string): Promise<void> {
    await chamar("PATCH", `/subscriptions/${encodeURIComponent(assinaturaRef)}`, { cancel_at_period_end: true });
  }

  async function clienteExiste(clienteRef: string): Promise<boolean> {
    try {
      const c = ler(clienteDoPolar, await chamar("GET", `/customers/${encodeURIComponent(clienteRef)}`));
      return !c.deleted_at;
    } catch (e) {
      if (e instanceof ErroDoProvedor && e.status === 404) return false;
      throw e;
    }
  }

  async function impostoPorFora(clienteRef: string): Promise<boolean> {
    const c = ler(clienteDoPolar, await chamar("GET", `/customers/${encodeURIComponent(clienteRef)}`));
    return PAISES_COM_IMPOSTO_POR_FORA.has(c.billing_address?.country ?? "");
  }

  async function apagarEndpoint(id: string): Promise<void> {
    try {
      await chamar("DELETE", `/webhooks/endpoints/${encodeURIComponent(id)}`);
    } catch (e) {
      if (!(e instanceof ErroDoProvedor && e.status === 404)) throw e;
    }
  }

  /** Apaga os avisos DESTA instalação (mesma URL ou mesmo nome com a marca), menos `exceto`. */
  async function removerWebhooks(url: string, exceto?: string): Promise<number> {
    const nossos = ler(listaDe(endpointDoPolar), await chamar("GET", "/webhooks/endpoints?limit=100")).items.filter(
      (e) => e.id !== exceto && (e.url === url || e.name === marcaDoAviso),
    );
    for (const e of nossos) await apagarEndpoint(e.id);
    return nossos.length;
  }

  /**
   * Cria o aviso novo e NÃO apaga nada: quem chama grava o segredo e só então
   * `confirmar()` apaga os antigos; se a gravação falhar, `desfazer()` apaga o novo.
   */
  async function prepararWebhook(url: string): Promise<WebhookPreparado> {
    const criado = ler(
      endpointCriado,
      await chamar("POST", "/webhooks/endpoints", {
        url,
        name: marcaDoAviso,
        format: "raw",
        events: [...EVENTOS_DO_WEBHOOK_POLAR],
        api_version: POLAR_VERSION,
      }),
    );
    return {
      segredo: criado.secret,
      confirmar: async () => {
        await removerWebhooks(url, criado.id);
      },
      desfazer: async () => {
        await apagarEndpoint(criado.id);
      },
    };
  }

  /** O portal do cliente do Polar: trocar cartão, ver pedidos, cancelar. */
  async function urlDeGerenciar(p: { clienteRef: string; urlDeVolta: string; organizacao: string }): Promise<string> {
    const sessao = ler(
      z.object({ customer_portal_url: z.string() }),
      await chamar("POST", "/customer-sessions/", { customer_id: p.clienteRef, return_url: p.urlDeVolta }),
    );
    const url = linkSeguro(sessao.customer_portal_url);
    if (url === null) throw new ErroDoProvedor(200, "resposta_invalida", false);
    return url;
  }

  return {
    id: "polar",
    testarChave,
    verificarWebhook: verificarWebhookPolar,
    compraDireta,
    garantirCliente,
    iniciarAssinatura,
    iniciarAjusteProporcional,
    lerPagamentoProporcional,
    expirarSessao,
    lerSituacao,
    trocarPlano,
    cancelarNoFim,
    prepararWebhook,
    removerWebhooks,
    clienteExiste,
    impostoPorFora,
    urlDeGerenciar,
  };
}
