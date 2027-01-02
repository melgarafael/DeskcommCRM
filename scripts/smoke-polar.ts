/**
 * Smoke do Polar, FORA do CI: prova o adaptador contra o SANDBOX real
 * (sandbox-api.polar.sh, API 2026-10) — as formas que o dublê do e2e supõe, o
 * produto privado por plano, o cliente por external_id, o e-mail de outra
 * empresa, o teste grátis em dias, a troca com next_period, o portal e o aviso.
 * Recusa token que não seja do sandbox: a base é sempre a do sandbox.
 *
 * Em DUAS fases, porque pagar o checkout é de gente:
 *   FASE=1  conecta, cria o aviso (example.com, apagado no fim da fase), o cliente,
 *           o produto e o checkout com teste grátis; imprime o link e guarda o estado.
 *   (pague o link no navegador com o cartão de teste do sandbox)
 *   FASE=2  lê a assinatura, agenda a troca, abre o portal, cria o ajuste avulso,
 *           marca o cancelamento no fim e arquiva os produtos do smoke.
 *
 * Uso: POLAR_SANDBOX_TOKEN="$(cat ~/.config/polar/sandbox-token)" FASE=1 pnpm exec tsx scripts/smoke-polar.ts
 * O token nunca é impresso. O estado (ids, nunca o token) fica em ~/.cache/smoke-polar.json.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { ErroDoProvedor } from "@/lib/cobranca/provedores/contrato";
import { POLAR_API_BASE, POLAR_VERSION, chavesDoSegredo, criarAdaptadorPolar, verificarWebhookPolar } from "@/lib/cobranca/provedores/polar";

const token = (process.env.POLAR_SANDBOX_TOKEN ?? "").trim();
const fase = process.env.FASE ?? "1";
if (!/^polar_oat_/.test(token)) {
  console.error("✗ falta POLAR_SANDBOX_TOKEN (polar_oat_…)");
  process.exit(2);
}
const ESTADO = join(homedir(), ".cache", "smoke-polar.json");

class FalhaDoSmoke extends Error {}
function falha(msg: string): never {
  throw new FalhaDoSmoke(msg);
}
const ok = (msg: string) => console.info(`✓ ${msg}`);

/** A credencial vai sempre como `teste:`: a base do adaptador é a do sandbox, e um token de produção leva 401. */
const adaptador = criarAdaptadorPolar({ lerChave: async () => `teste:${token}`, marca: "smoke-polar" });

/** Leitura crua, só para conferir o que o adaptador não devolve (produtos, endpoints). */
async function cru(caminho: string, init?: RequestInit): Promise<unknown> {
  const r = await fetch(`${POLAR_API_BASE.teste}${caminho}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "polar-version": POLAR_VERSION, accept: "application/json", "content-type": "application/json" },
  });
  if (r.status === 204) return null;
  const corpo = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) falha(`${init?.method ?? "GET"} ${caminho} → ${r.status} ${JSON.stringify(corpo).slice(0, 300)}`);
  return corpo;
}

interface Estado {
  orgId: string;
  clienteRef: string;
  plano: { id: string; nome: string; precoCents: number; moeda: "USD"; intervalo: "mes" };
  maior: { id: string; nome: string; precoCents: number; moeda: "USD"; intervalo: "mes" };
  checkoutId: string;
  url: string;
}

async function fase1(): Promise<void> {
  const teste = await adaptador.testarChave({ modoExigido: "teste" });
  if (!teste.ok) falha(`testarChave recusou: ${teste.motivo}`);
  ok("token do sandbox aceito (GET /customers/)");

  // ── Aviso de pagamento: cria, confere o segredo e apaga ──────────────
  const url = `https://example.com/api/v1/webhooks/cobranca/polar-smoke-${randomUUID().slice(0, 8)}`;
  // O Polar não usa o e-mail do dono (só o Asaas usa) e nunca devolve o ramo `manual`.
  const aviso = await adaptador.prepararWebhook(url, "smoke-polar@example.com");
  if ("manual" in aviso) falha("o Polar devolveu o ramo manual; esperado o aviso criado pela API");
  if (!aviso.segredo.startsWith("whsec_")) falha("o segredo do aviso não começa com whsec_");
  const chaves = chavesDoSegredo(aviso.segredo);
  ok(`aviso criado; o segredo dá ${chaves.length} chave(s) (padrão ${chaves.length === 2 ? "novo + legado" : "só legado"})`);
  await aviso.confirmar();
  const endpoints = (await cru("/webhooks/endpoints?limit=100")) as { items: { url: string; format?: string; events?: string[] }[] };
  const nosso = endpoints.items.find((e) => e.url === url);
  if (!nosso) falha("o aviso criado não aparece na lista do Polar");
  if (nosso.format !== "raw") falha(`formato do aviso = ${String(nosso.format)}, esperado raw`);
  ok(`aviso listado com format=raw e ${nosso.events?.length ?? 0} eventos`);
  // Assinatura no padrão Standard Webhooks, com a chave que o segredo real dá.
  const corpo = JSON.stringify({ type: "order.paid", timestamp: new Date().toISOString(), data: { customer_id: "c" } });
  const { createHmac } = await import("node:crypto");
  const ts = Math.floor(Date.now() / 1000);
  const assinatura = createHmac("sha256", chaves[0] as Buffer).update(`msg_smoke.${ts}.${corpo}`).digest("base64");
  const sinal = verificarWebhookPolar(corpo, new Headers({ "webhook-id": "msg_smoke", "webhook-timestamp": String(ts), "webhook-signature": `v1,${assinatura}` }), aviso.segredo, new Date());
  if (sinal?.clienteRef !== "c") falha("a verificação não aceitou um aviso assinado com o segredo real");
  ok("aviso assinado com o segredo real é aceito pela verificação");
  const removidos = await adaptador.removerWebhooks(url);
  if (removidos !== 1) falha(`removerWebhooks apagou ${removidos}, esperado 1`);
  ok("aviso do smoke apagado");

  // ── Cliente por external_id; e-mail de outra empresa recusado ─────────
  const orgId = randomUUID();
  const email = `smoke-polar-${orgId.slice(0, 8)}@mailinator.com`;
  const clienteRef = await adaptador.garantirCliente({ id: orgId, nome: "Smoke Polar", email, documento: null });
  const deNovo = await adaptador.garantirCliente({ id: orgId, nome: "Smoke Polar", email, documento: null });
  if (deNovo !== clienteRef) falha("garantirCliente criou outro cliente para a mesma empresa");
  ok("cliente criado e achado de novo pelo external_id");
  try {
    await adaptador.garantirCliente({ id: randomUUID(), nome: "Outra", email, documento: null });
    falha("o mesmo e-mail foi aceito para outra empresa");
  } catch (e) {
    if (!(e instanceof ErroDoProvedor) || e.codigo !== "email_de_outra_empresa") throw e;
    ok("e-mail de cliente de outra empresa é recusado (email_de_outra_empresa)");
  }

  // ── Produto privado e checkout com teste grátis ───────────────────────
  const plano = { id: randomUUID(), nome: "Smoke mensal USD", precoCents: 1000, moeda: "USD" as const, intervalo: "mes" as const };
  const maior = { id: randomUUID(), nome: "Smoke maior USD", precoCents: 2000, moeda: "USD" as const, intervalo: "mes" as const };
  const trialAte = new Date(Date.now() + 3 * 86_400_000 + 60_000);
  const volta = "https://example.com/app/settings/billing";
  const primeiro = await adaptador.iniciarAssinatura({ clienteRef, orgId, plano, trialAte, urlDeVolta: volta, chaveIdempotencia: randomUUID() });
  const segundo = await adaptador.iniciarAssinatura({ clienteRef, orgId, plano, trialAte, urlDeVolta: volta, chaveIdempotencia: randomUUID() });
  const produtos = (await cru(`/products/?${new URLSearchParams({ "metadata[plano_id]": plano.id, limit: "10" })}`)) as {
    items: { id: string; visibility?: string; recurring_interval?: string; prices: { price_amount?: number; price_currency?: string }[] }[];
  };
  if (produtos.items.length !== 1) falha(`o plano virou ${produtos.items.length} produtos, esperado 1`);
  const p = produtos.items[0];
  if (p?.visibility !== "private" || p.recurring_interval !== "month") falha(`produto com visibility=${p?.visibility} e intervalo=${p?.recurring_interval}`);
  ok(`um produto privado mensal por plano (${p.prices[0]?.price_currency} ${p.prices[0]?.price_amount})`);
  if (!primeiro.url.startsWith("https://")) falha("o link do checkout não é https");
  ok(`checkout com teste grátis criado (expira ${primeiro.expiraEm?.toISOString() ?? "?"})`);
  try {
    await adaptador.expirarSessao(segundo.sessaoId ?? "");
    falha("expirarSessao aceitou um checkout aberto");
  } catch (e) {
    if (!(e instanceof ErroDoProvedor) || e.codigo !== "sessao_nao_expira_no_polar") throw e;
    ok("checkout aberto não é dado como expirado (sessao_nao_expira_no_polar)");
  }
  const antes = await adaptador.lerSituacao({ clienteRef, organizacao: orgId });
  if (antes.existe || antes.assinaturasVivas !== 0) falha("há assinatura antes de pagar");
  ok(`antes de pagar: ${antes.statusBruto}`);

  const estado: Estado = { orgId, clienteRef, plano, maior, checkoutId: primeiro.sessaoId ?? "", url: primeiro.url };
  mkdirSync(join(homedir(), ".cache"), { recursive: true });
  writeFileSync(ESTADO, JSON.stringify(estado, null, 2), { mode: 0o600 });
  console.info(`\nPAGUE ESTE LINK no navegador (cartão de teste do sandbox) e rode a FASE=2:\n${primeiro.url}\n`);
}

async function fase2(): Promise<void> {
  const e = JSON.parse(readFileSync(ESTADO, "utf8")) as Estado;
  const s = await adaptador.lerSituacao({ clienteRef: e.clienteRef, organizacao: e.orgId });
  console.info(`  situação: ${s.statusBruto} | vivas ${s.assinaturasVivas} | teste até ${s.emTesteNoProvedorAte?.toISOString() ?? "-"} | preço ${s.precoCents}`);
  if (s.assinaturasVivas !== 1 || !s.assinaturaRef) falha("depois de pagar, não há UMA assinatura viva — o link foi pago?");
  if (s.statusBruto.startsWith("trialing") && !s.emTesteNoProvedorAte) falha("em teste sem a data do fim do teste");
  if (s.precoCents !== e.plano.precoCents) falha(`preço lido ${s.precoCents}, esperado ${e.plano.precoCents}`);
  ok(`assinatura lida: ${s.statusBruto}, preço ${s.precoCents}`);
  if (!(await adaptador.clienteExiste(e.clienteRef))) falha("clienteExiste = false para o cliente vivo");
  ok("clienteExiste");

  await adaptador.trocarPlano({ assinaturaRef: s.assinaturaRef, plano: e.maior });
  const trocada = await adaptador.lerSituacao({ clienteRef: e.clienteRef, organizacao: e.orgId });
  if (!trocada.statusBruto.includes(":troca_agendada")) console.info(`  ⚠ sem pending_update depois da troca: ${trocada.statusBruto} (o Polar pode aplicar na hora em trial)`);
  if (trocada.precoCents !== e.maior.precoCents) falha(`depois da troca o preço lido é ${trocada.precoCents}, esperado ${e.maior.precoCents}`);
  ok(`troca next_period: ${trocada.statusBruto}, preço que vale ${trocada.precoCents}`);

  const portal = await adaptador.urlDeGerenciar({ clienteRef: e.clienteRef, urlDeVolta: "https://example.com/app/settings/billing", organizacao: e.orgId });
  if (!portal?.startsWith("https://")) falha("portal sem link https");
  ok("portal do cliente aberto");

  const ajuste = await adaptador.iniciarAjusteProporcional({
    clienteRef: e.clienteRef, orgId: e.orgId, plano: e.maior, valorCents: 500, chaveIdempotencia: randomUUID(), urlDeVolta: "https://example.com/app/settings/billing",
  });
  const situacaoDoAjuste = await adaptador.lerPagamentoProporcional(ajuste.pagamentoRef);
  if (situacaoDoAjuste !== "pendente") falha(`ajuste novo = ${situacaoDoAjuste}, esperado pendente`);
  ok("ajuste avulso de US$ 5,00 criado e pendente");

  await adaptador.cancelarNoFim(s.assinaturaRef);
  const cancelada = await adaptador.lerSituacao({ clienteRef: e.clienteRef, organizacao: e.orgId });
  if (!cancelada.cancelaNoFim) falha("cancelarNoFim não marcou o cancelamento");
  ok(`cancelamento no fim: ${cancelada.statusBruto}`);

  const produtos = (await cru(`/products/?${new URLSearchParams({ "metadata[cobranca_do_revendedor]": "smoke-polar", is_archived: "false", limit: "50" })}`)) as { items: { id: string }[] };
  for (const p of produtos.items) await cru(`/products/${p.id}`, { method: "PATCH", body: JSON.stringify({ is_archived: true }) });
  ok(`${produtos.items.length} produto(s) do smoke arquivado(s)`);
}

(async () => {
  try {
    if (fase === "1") await fase1();
    else if (fase === "2") await fase2();
    else falha(`FASE=${fase}: use 1 ou 2`);
    console.info("\nSMOKE OK");
  } catch (e) {
    if (e instanceof FalhaDoSmoke) console.error(`✗ ${e.message}`);
    else if (e instanceof ErroDoProvedor) console.error(`✗ o Polar recusou: status ${e.status} código ${e.codigo}`);
    else console.error(e);
    process.exit(1);
  }
})();
