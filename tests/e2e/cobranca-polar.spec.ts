/**
 * E2E [P0] — Cartão em dólar pelo Polar, pela tela, com receiver real (jornada da
 * cobrança do revendedor, quarto provedor). Variação CURTA da cobranca-revendedor
 * (Stripe): régua, suspensão e troca de plano são as mesmas e já são provadas lá.
 * Aqui, só o que o Polar muda:
 *   1. o dono escolhe Polar na Conexão, vê o campo Ambiente, tem o token com cara
 *      errada recusado pela tela e conecta o de sandbox — o dialeto /polar/v1 do
 *      dublê em 127.0.0.1:3995; o aviso nasce pela API, com o segredo cifrado;
 *   2. com o Polar conectado, plano em real é recusado e plano em dólar é salvo;
 *   3. "Assinar" abre o checkout do Polar com o teste grátis em dias, e a volta
 *      mostra a 1ª cobrança agendada; o plano virou produto PRIVADO no Polar;
 *   4. os avisos chegam no padrão Standard Webhooks e viram só ponteiro; o forjado é recusado;
 *   5. a 1ª cobrança paga → "Em dia"; "Gerenciar pagamento" abre o portal do Polar;
 *   6. compra pelo site: `/comprar` abre o checkout sem conta, a empresa nasce do
 *      pagamento, a pessoa cria a senha pelo link e cai no assistente. E-mail que já
 *      tem conta não ganha empresa nem sessão.
 * Self-contida: o que a J43 já prova pela tela (ligar, cadastro) nasce pelo service
 * role; tudo morre no `finally`, e as chaves da instalação voltam ao que eram.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { EVENTOS_DO_WEBHOOK_POLAR, POLAR_VERSION } from "@/lib/cobranca/provedores/polar";

import { esperarARevelacaoNasCargas, test, expect, type BrowserContext } from "./helpers/test";
import { seguirLinkDeAcesso } from "./helpers/auth";
import {
  assinaturaDe, criarPessoa, db, drenarAte, entrar, fotografarChaves, inserir, restaurarChaves, senha, type FotoDasChaves,
} from "./helpers/cobranca";
import { portaDoDubleDaCobranca, subirProvedorDeCobranca, type ProvedorDeCobrancaFalso } from "./fixtures/provedor-de-cobranca";

const sufixo = randomUUID().slice(0, 8);
const EVIDENCIA = "evidence/cobranca-polar";
/** Montado agora, em pedaços: a varredura de segredo do GitHub barra literal com cara de token. */
const TOKEN = ["polar", "oat", randomBytes(18).toString("hex")].join("_");
const PLANO = `Mensal USD E2E ${sufixo}`;
const EMPRESA = `Loja-Polar-${sufixo}`;
/** Para a limpeza achar o rastro do aviso forjado (valid_signature=false, sem external_id). */
const INICIO = new Date().toISOString();

test("[P0] Polar: conectar o sandbox, plano só em dólar, assinar com teste grátis e pagar", async ({ page, browser, request }) => {
  test.setTimeout(480_000);
  page.setDefaultTimeout(20_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const pessoas: string[] = [];
  const orgs: string[] = [];
  const contextos: BrowserContext[] = [];
  let duble: ProvedorDeCobrancaFalso | null = null;
  let falhaDoCenario: unknown;
  const foto: FotoDasChaves = await fotografarChaves();

  try {
    // ── 0. Precondições e semente ───────────────────────────────────────────
    expect(portaDoDubleDaCobranca(), "o servidor sob teste não nasceu apontado para o dublê").toBe(3995);
    duble = await subirProvedorDeCobranca({ porta: portaDoDubleDaCobranca() });
    const ligar = await db.from("platform_config").upsert(
      { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
      { onConflict: "chave" },
    );
    if (ligar.error) throw ligar.error;

    const dono = await criarPessoa("dono-polar", sufixo);
    pessoas.push(dono.id);
    const orgDoDono = await inserir("organizations", { slug: `cob-polar-dono-${sufixo}`, display_name: `Casa do dono ${sufixo}`, legal_name: "Casa do dono", onboarded_at: new Date().toISOString() });
    orgs.push(orgDoDono);
    const vincDono = await db.from("user_organizations").insert({ organization_id: orgDoDono, user_id: dono.id, role: "admin", accepted_at: new Date().toISOString() });
    if (vincDono.error) throw vincDono.error;
    const pa = await db.from("platform_admins").insert({ user_id: dono.id, granted_by: dono.id, scope: "full", mfa_required: false, reason: "E2E cobrança Polar" });
    if (pa.error) throw pa.error;

    const adminB = await criarPessoa("admin-polar", sufixo);
    pessoas.push(adminB.id);
    // Em dólar, como os clientes de fora do Brasil de quem cobra pelo Polar.
    const orgB = await inserir("organizations", { slug: `cob-polar-b-${sufixo}`, display_name: EMPRESA, legal_name: EMPRESA, currency: "USD", onboarded_at: new Date().toISOString() });
    orgs.push(orgB);
    const vincB = await db.from("user_organizations").insert({ organization_id: orgB, user_id: adminB.id, role: "admin", accepted_at: new Date().toISOString() });
    if (vincB.error) throw vincB.error;

    // ── 1. O dono escolhe Polar e conecta o sandbox ─────────────────────────
    await entrar(page, dono.email);
    await page.goto("/admin/cobranca");
    await page.getByRole("tab", { name: "Conexão" }).click();
    await expect(page.getByText(/cobra o cartão em dólar todo mês/)).toBeVisible();
    await page.getByLabel("Provedor").selectOption("polar");
    const ambiente = page.getByLabel("Ambiente do Polar");
    await expect(ambiente).toHaveValue("teste");
    // Token de outro produto (cara de chave da Stripe): a tela recusa sem chamar o Polar.
    await page.getByLabel("Token de organização do Polar").fill(["sk", "test", randomBytes(12).toString("hex")].join("_"));
    await page.getByRole("button", { name: "Testar e conectar" }).click();
    await expect(page.getByText(/começa com polar_oat_/).first()).toBeVisible();
    expect(duble.polar.chamadas, "um token com cara errada chegou ao Polar").toHaveLength(0);

    await page.getByLabel("Token de organização do Polar").fill(TOKEN);
    await page.getByRole("button", { name: "Testar e conectar" }).click();
    await expect(page.getByText("MODO DE TESTE").first()).toBeVisible();
    await expect(page.getByText(`…${TOKEN.slice(-4)}`).first()).toBeVisible();
    const segredo = duble.polar.segredoDoWebhook() ?? "";
    expect(segredo, "o aviso não nasceu pela API do dublê").toMatch(/^whsec_/);
    expect(duble.polar.quantosWebhooks(), "conectar deixou mais de um aviso no Polar").toBe(1);
    expect(duble.polar.urlDoWebhook()).toBe(`${process.env.NEXT_PUBLIC_APP_URL}/api/v1/webhooks/cobranca/polar`);
    expect([...duble.polar.eventosDoWebhook()].sort()).toEqual([...EVENTOS_DO_WEBHOOK_POLAR].sort());
    const html = await page.content();
    // includes + toBe(false): `not.toContain` imprimiria o segredo inteiro no log justamente ao falhar.
    expect(html.includes(TOKEN), "o token apareceu na tela").toBe(false);
    expect(html.includes(segredo), "o segredo do aviso apareceu na tela").toBe(false);
    const guardadas = await db.from("platform_config").select("chave, eh_segredo, last4, valor").in("chave", ["POLAR_ACCESS_TOKEN", "POLAR_WEBHOOK_SECRET", "COBRANCA_PROVEDOR"]);
    if (guardadas.error) throw guardadas.error;
    expect(guardadas.data.find((g) => g.chave === "POLAR_ACCESS_TOKEN")).toMatchObject({ eh_segredo: true, last4: TOKEN.slice(-4), valor: null });
    expect(guardadas.data.find((g) => g.chave === "POLAR_WEBHOOK_SECRET")).toMatchObject({ eh_segredo: true, valor: null });
    expect(guardadas.data.find((g) => g.chave === "COBRANCA_PROVEDOR")?.valor).toBe("polar");
    expect(JSON.stringify(guardadas.data).includes(TOKEN), "o token ficou em claro no banco").toBe(false);
    await page.screenshot({ path: `${EVIDENCIA}/conexao-polar-modo-de-teste.png`, fullPage: true });

    // ── 2. Com o Polar, plano em real é recusado; em dólar, salvo ───────────
    await page.getByRole("tab", { name: "Planos" }).click();
    await page.getByLabel("Nome do plano").fill(PLANO);
    await page.getByLabel("Preço (BRL)").fill("49,90");
    await page.getByLabel("Dias de teste grátis").fill("7");
    await page.getByRole("button", { name: "Salvar plano" }).click();
    await expect(page.getByText(/o Polar cobra só em dólar/).first()).toBeVisible();
    expect((await db.from("cobranca_planos").select("id").eq("nome", PLANO)).data, "plano em real foi salvo com o Polar conectado").toEqual([]);
    await page.getByLabel("Moeda").selectOption("USD");
    await page.getByLabel("Preço (USD)").fill("49,90");
    await page.getByRole("button", { name: "Salvar plano" }).click();
    await expect(page.getByText(PLANO)).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/planos-polar-em-dolar.png`, fullPage: true });
    const plano = await db.from("cobranca_planos").select("id, moeda, preco_cents").eq("nome", PLANO).single();
    if (plano.error) throw plano.error;
    expect(plano.data).toMatchObject({ moeda: "USD", preco_cents: 4990 });
    const planoId = plano.data.id as string;
    const trialAte = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const assina = await db.from("cobranca_assinaturas").insert({ organization_id: orgB, plano_id: planoId, estado: "trial", trial_ate: trialAte });
    if (assina.error) throw assina.error;

    // ── 3. Assinar: checkout do Polar com teste grátis em dias ──────────────
    const ctxB = await browser.newContext();
    ctxB.on("page", esperarARevelacaoNasCargas);
    contextos.push(ctxB);
    const pB = await ctxB.newPage();
    pB.setDefaultTimeout(20_000);
    await entrar(pB, adminB.email);
    await pB.goto("/app/settings/billing");
    await pB.getByRole("button", { name: "Assinar", exact: true }).click();
    await pB.waitForURL((url) => url.origin === duble?.base && url.pathname.startsWith("/polar-checkout/"));
    await expect(pB.getByRole("heading", { name: "Checkout de teste do Polar" })).toBeVisible();
    await expect(pB.getByText(PLANO)).toBeVisible();
    // trial_ate a 3 dias, menos os segundos até o clique: o Polar conta dias inteiros, para cima (21/12/2026).
    await expect(pB.getByText("3 dias grátis, depois US$ 49.90.")).toBeVisible();
    await pB.screenshot({ path: `${EVIDENCIA}/checkout-polar.png`, fullPage: true });
    await pB.getByRole("button", { name: "Pagar com cartão de teste do Polar" }).click();
    await pB.waitForURL(/\/app\/settings\/billing\?voltou=1/);
    await expect(pB.getByText(/1ª cobrança agendada/)).toBeVisible({ timeout: 60_000 });
    await pB.screenshot({ path: `${EVIDENCIA}/billing-polar-cobranca-agendada.png`, fullPage: true });
    const cliente = duble.polar.clienteDaOrg(orgB) ?? "";
    expect(cliente, "o cliente do Polar não nasceu com external_id = id da empresa").toMatch(/^[0-9a-f-]{36}$/);
    await expect.poll(async () => assinaturaDe(orgB)).toMatchObject({ estado: "trial", provedor: "polar", modo: "teste", provedor_cliente_id: cliente });
    const produtos = duble.polar.produtosDoPlano(planoId);
    expect(produtos, "o plano não virou UM produto privado em dólar").toEqual([{ id: expect.any(String), name: PLANO, visibility: "private", preco: 4990, moeda: "usd" }]);
    const pedido = duble.polar.chamadas.find((c) => c.metodo === "POST" && c.caminho === "/checkouts/")?.corpo;
    expect(pedido).toMatchObject({ allow_trial: true, trial_interval: "day", trial_interval_count: 3, customer_id: cliente });

    // ── 4. Os avisos chegaram assinados e viraram só ponteiro ───────────────
    const ids = duble.polar.avisos.map((a) => a.eventoId);
    expect(ids.length, "nenhum aviso do Polar chegou ao app").toBeGreaterThan(0);
    expect(duble.polar.avisos.every((a) => a.status === 200), JSON.stringify(duble.polar.avisos)).toBe(true);
    const linhas = await db.from("webhook_events_log").select("organization_id, headers, raw_body, status, signature_header").eq("provider", "polar").in("external_id", ids);
    if (linhas.error) throw linhas.error;
    expect(linhas.data).toHaveLength(ids.length);
    for (const l of linhas.data) {
      expect(l.organization_id).toBeNull();
      expect(l.headers).toBeNull();
      expect(Object.keys(JSON.parse(l.raw_body as string)).sort()).toEqual(["id", "type"]);
      expect(l.signature_header).toMatch(/^v1,[A-Za-z0-9+/=]{40,}$/);
      expect(JSON.stringify(l).includes(segredo), "o segredo do aviso entrou no arquivo de avisos").toBe(false);
    }
    expect(linhas.data.some((l) => l.status === "processed"), "nenhum aviso do Polar acordou a leitura").toBe(true);
    expect(linhas.data.filter((l) => l.status === "error"), "aviso válido do Polar sem empresa").toEqual([]);
    expect(await duble.polar.enviarAvisoForjado(cliente), "aviso com assinatura errada foi aceito").toBe(401);

    // ── 5. A 1ª cobrança paga: "Em dia"; o portal é o do Polar ──────────────
    await duble.polar.cobrarAgora(cliente);
    await drenarAte(request, "assinatura ativa pelo Polar", async () => (await assinaturaDe(orgB)).estado === "ativa");
    await pB.goto("/app/settings/billing");
    await expect(pB.getByText("Em dia", { exact: true })).toBeVisible();
    expect(await pB.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    await pB.screenshot({ path: `${EVIDENCIA}/billing-polar-em-dia.png`, fullPage: true });
    await pB.getByRole("button", { name: "Gerenciar pagamento" }).click();
    await pB.waitForURL((url) => url.origin === duble?.base && url.pathname === `/polar-portal/${cliente}`);
    await expect(pB.getByRole("heading", { name: "Portal do cliente do Polar" })).toBeVisible();

    // ── 6. Compra pelo site, sem conta: o dono copia o link do plano oferecido ──
    const oferecer = await db.from("cobranca_planos").update({ oferecido_ao_cliente: true }).eq("id", planoId);
    if (oferecer.error) throw oferecer.error;
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/admin/cobranca?aba=planos");
    await page.getByRole("listitem").filter({ hasText: PLANO }).getByRole("button", { name: "Copiar link de compra" }).click();
    const linkDeCompra = await page.evaluate(() => navigator.clipboard.readText());
    expect(linkDeCompra).toBe(`${process.env.NEXT_PUBLIC_APP_URL}/comprar?plano=${planoId}`);

    const ctxC = await browser.newContext({ locale: "es-MX", timezoneId: "America/Mexico_City" });
    ctxC.on("page", esperarARevelacaoNasCargas);
    contextos.push(ctxC);
    const pC = await ctxC.newPage();
    pC.setDefaultTimeout(20_000);
    const emailNovo = `cob-compra-${sufixo}@invariant.test`;
    const comprar = async (email: string) => {
      await pC.goto(linkDeCompra);
      expect(new URL(pC.url()).pathname, "o link de compra não chegou ao checkout").toMatch(/^\/polar-checkout\//);
      await expect(pC.getByText("7 dias grátis, depois US$ 49.90.")).toBeVisible();
      await pC.getByLabel("E-mail").fill(email);
      await pC.getByRole("button", { name: "Pagar com cartão de teste do Polar" }).click();
      await pC.waitForURL(/\/compra\?checkout_id=[0-9a-f-]{36}$/);
    };
    await comprar(emailNovo);
    await expect(pC.getByRole("heading", { name: "Tu cuenta está lista" })).toBeVisible();
    await expect(pC.getByText("co***@invariant.test")).toBeVisible();
    await pC.screenshot({ path: `${EVIDENCIA}/compra-conta-pronta.png`, fullPage: true });
    const compradora = duble.polar.clientePorEmail(emailNovo) ?? "";
    const nova = await db.from("organizations").select("id, created_by, locale, currency, timezone, onboarded_at").eq("settings->provisioning->>external_id", compradora);
    if (nova.error) throw nova.error;
    orgs.push(...nova.data.map((o) => o.id as string));
    pessoas.push(...nova.data.map((o) => o.created_by as string));
    expect(nova.data, "o pagamento não criou UMA empresa em espanhol e pesos mexicanos").toMatchObject([{ locale: "es", currency: "MXN", timezone: "America/Mexico_City", onboarded_at: null }]);
    const orgC = nova.data[0]!.id as string;
    await expect.poll(async () => assinaturaDe(orgC)).toMatchObject({ estado: "trial", plano_id: planoId, provedor: "polar", modo: "teste", provedor_cliente_id: compradora, provedor_assinatura_id: expect.any(String) });
    expect(duble.polar.clienteDaOrg(orgC), "o cliente do Polar não ficou ligado à empresa nova").toBe(compradora);
    // Pagar não abre sessão: a área logada ainda manda para o login.
    await pC.goto("/app");
    await expect(pC).toHaveURL(/\/login/);

    // O link que vai no e-mail, com um token de verdade (este ambiente não tem servidor de e-mail).
    const acesso = await db.auth.admin.generateLink({ type: "recovery", email: emailNovo });
    if (acesso.error) throw acesso.error;
    await seguirLinkDeAcesso(pC, `${process.env.NEXT_PUBLIC_APP_URL}/auth/confirm?type=recovery&token_hash=${acesso.data.properties.hashed_token}`);
    await expect(pC).toHaveURL(/\/login\/reset/);
    await pC.locator("#password").fill(senha);
    await pC.locator("#password_confirm").fill(senha);
    await pC.locator('button[type="submit"]').click();
    await pC.waitForURL(/\/login\?reset=success/);
    await pC.locator('input[type="email"]').fill(emailNovo);
    await pC.locator('input[type="password"]').fill(senha);
    await pC.getByRole("button", { name: "Entrar", exact: true }).click();
    await pC.waitForURL(/\/onboarding\//, { timeout: 60_000 });
    await expect(pC.getByRole("heading").first()).toBeVisible();
    await pC.screenshot({ path: `${EVIDENCIA}/compra-assistente-de-inicio.png`, fullPage: true });

    // Pagar com o e-mail de quem já tem conta: nenhuma empresa nova, e a tela diz o que fazer.
    await comprar(dono.email);
    await expect(pC.getByRole("heading", { name: "Recibimos tu suscripción" })).toBeVisible();
    await pC.screenshot({ path: `${EVIDENCIA}/compra-email-ja-tem-conta.png`, fullPage: true });
    const doDono = await db.from("organizations").select("id").eq("settings->provisioning->>external_id", duble.polar.clientePorEmail(dono.email) ?? "");
    if (doDono.error) throw doDono.error;
    expect(doDono.data, "o e-mail de uma conta existente ganhou empresa por quem só o digitou").toEqual([]);

    // ── Contrato do que o app mandou ao provedor ────────────────────────────
    expect(duble.falhas).toEqual([]);
    expect(duble.polar.chamadas.every((c) => c.token === TOKEN), "alguma chamada saiu sem o token no cabeçalho").toBe(true);
    expect(duble.polar.chamadas.every((c) => c.versao === POLAR_VERSION), "alguma chamada saiu sem Polar-Version").toBe(true);
    expect(duble.polar.chamadas.filter((c) => c.metodo === "POST" && c.caminho === "/checkouts/" && c.corpo?.customer_id === cliente), "o checkout da empresa foi pedido mais de uma vez").toHaveLength(1);
  } catch (erro) {
    falhaDoCenario = erro;
    throw erro;
  } finally {
    const errosDaLimpeza: unknown[] = [];
    try {
      await restaurarChaves(foto);
    } catch (e) {
      errosDaLimpeza.push(e);
    }
    try {
      await duble?.fechar();
    } catch (e) {
      errosDaLimpeza.push(e);
    }
    try {
      const fechamentos = await Promise.allSettled(contextos.map((c) => c.close()));
      const falhas = fechamentos.filter((r) => r.status === "rejected");
      if (falhas.length) throw new AggregateError(falhas.map((r) => r.reason), "falha ao fechar contextos");
      const ids = duble?.polar.avisos.map((a) => a.eventoId) ?? [];
      if (ids.length) {
        const r = await db.from("webhook_events_log").delete().eq("provider", "polar").in("external_id", ids);
        if (r.error) throw r.error;
      }
      const rastro = await db.from("webhook_events_log").delete().eq("provider", "polar").eq("valid_signature", false).gte("received_at", INICIO);
      if (rastro.error) throw rastro.error;
      // A trava da Task 33A do PR 3a recusa apagar empresa com assinatura viva: a assinatura sai antes.
      const assinaturas = await db.from("cobranca_assinaturas").delete().in("organization_id", orgs);
      if (assinaturas.error) throw assinaturas.error;
      for (const org of orgs) {
        const r = await db.from("organizations").delete().eq("id", org);
        if (r.error) throw r.error;
      }
      const planos = await db.from("cobranca_planos").delete().eq("nome", PLANO);
      if (planos.error) throw planos.error;
      const pas = await db.from("platform_admins").delete().in("user_id", pessoas);
      if (pas.error) throw pas.error;
      for (const id of pessoas) {
        const r = await db.auth.admin.deleteUser(id);
        if (r.error) throw r.error;
      }
    } catch (e) {
      errosDaLimpeza.push(e);
    }
    if (errosDaLimpeza.length) {
      const motivos = errosDaLimpeza.map((e) => (e instanceof Error ? e.message : String(e))).join(" | ");
      test.info().annotations.push({ type: "cleanup", description: `limpeza incompleta: orgs ${orgs.join(",")} — ${motivos}` });
      if (!falhaDoCenario) throw errosDaLimpeza[0];
    }
  }
});
