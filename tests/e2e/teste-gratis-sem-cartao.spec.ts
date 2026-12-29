/**
 * E2E — Teste grátis pelo site do revendedor, sem cartão (jornada J88).
 *
 *   1. o dono põe no plano um teto de IA menor para quem está em teste e o usa no cadastro;
 *   2. o formulário do site (um servidor, com o segredo da instalação) pede a conta; a
 *      pessoa cria a senha pelo link do e-mail e cai no assistente, sem pagar nada;
 *   3. nos 3 últimos dias e depois do fim, o convite para assinar abre na tela, fecha
 *      com um toque e não tapa a tela do plano; quem assina deixa de vê-lo.
 *
 * O bloqueio é da régua, provado em `cobranca-revendedor.spec.ts`; as contas do teto no
 * Postgres, em `tests/invariants/teto-de-ia-do-teste-gratis.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { test, expect, esperarARevelacaoNasCargas } from "./helpers/test";
import { seguirLinkDeAcesso } from "./helpers/auth";
import { assinaturaDe, criarPessoa, db, entrar, fotografarChaves, inserir, restaurarChaves, senha, type FotoDasChaves } from "./helpers/cobranca";

const sufixo = randomUUID().slice(0, 8);
const EVIDENCIA = "evidence/teste-gratis-sem-cartao";
const PLANO = `Básico teste ${sufixo}`;
const daquiA = (dias: number) => new Date(Date.now() + dias * 86_400_000 - 3_600_000).toISOString();

test("[P0] o formulário do site cria a conta em teste, sem cartão, e o sistema convida a assinar no fim", async ({ page, browser, request }) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(20_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const segredo = process.env.TENANT_PROVISIONING_SECRET ?? "";
  expect(segredo.length, "TENANT_PROVISIONING_SECRET falta no .env.e2e — rode `pnpm e2e:env`").toBeGreaterThanOrEqual(32);
  const foto: FotoDasChaves = await fotografarChaves();
  const pessoas: string[] = [];
  const orgs: string[] = [];
  let falhaDoCenario: unknown;
  const ctx = await browser.newContext({ locale: "es-MX", timezoneId: "America/Mexico_City" });
  ctx.on("page", esperarARevelacaoNasCargas);

  try {
    const ligar = await db.from("platform_config").upsert(
      { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
      { onConflict: "chave" },
    );
    if (ligar.error) throw ligar.error;
    const dono = await criarPessoa("dono-teste", sufixo);
    pessoas.push(dono.id);
    const casa = await inserir("organizations", { slug: `teste-dono-${sufixo}`, display_name: `Casa do dono ${sufixo}`, legal_name: "Casa do dono", onboarded_at: new Date().toISOString() });
    orgs.push(casa);
    const vinculo = await db.from("user_organizations").insert({ organization_id: casa, user_id: dono.id, role: "admin", accepted_at: new Date().toISOString() });
    if (vinculo.error) throw vinculo.error;
    const pa = await db.from("platform_admins").insert({ user_id: dono.id, granted_by: dono.id, scope: "full", mfa_required: false, reason: "E2E teste grátis" });
    if (pa.error) throw pa.error;

    // ── 1. O plano: teto do teste menor que o do plano ──────────────────────
    await entrar(page, dono.email);
    await page.goto("/admin/cobranca");
    await page.getByRole("tab", { name: "Planos" }).click();
    await page.getByLabel("Nome do plano").fill(PLANO);
    await page.getByLabel("Moeda").selectOption("USD");
    await page.getByLabel("Preço (USD)").fill("79,00");
    await page.getByLabel("Dias de teste grátis").fill("14");
    await page.getByLabel("Teto de uso de IA por mês (US$)").fill("57");
    await page.getByLabel("Teto de IA no teste grátis (US$)").fill("15");
    await page.screenshot({ path: `${EVIDENCIA}/plano-com-teto-do-teste.png`, fullPage: true });
    await page.getByRole("button", { name: "Salvar plano" }).click();
    const linha = page.getByRole("listitem").filter({ hasText: PLANO }).or(page.locator("tr", { hasText: PLANO })).first();
    await expect(linha).toContainText("no teste: US$ 15,00");
    await linha.getByRole("button", { name: "Usar no cadastro" }).click();
    await expect.poll(async () => (await db.from("cobranca_planos").select("padrao_no_cadastro").eq("nome", PLANO).single()).data?.padrao_no_cadastro).toBe(true);
    const plano = await db.from("cobranca_planos").select("id, teto_ia_usd_cents, teto_ia_teste_usd_cents").eq("nome", PLANO).single();
    if (plano.error) throw plano.error;
    expect(plano.data).toMatchObject({ teto_ia_usd_cents: 5700, teto_ia_teste_usd_cents: 1500 });

    // ── 2. O formulário do site ─────────────────────────────────────────────
    const email = `teste-site-${sufixo}@invariant.test`;
    const whatsapp = `52155${Date.now().toString().slice(-7)}`;
    const pedir = () =>
      request.post("/api/v1/tenants/provision", {
        headers: { Authorization: `Bearer ${segredo}` },
        data: {
          integration: "site-e2e", external_id: whatsapp, organization_name: `Tienda ${sufixo}`, owner_email: email, owner_name: "Ana Ruiz",
          access_email: true, locale: "es", timezone: "America/Mexico_City", country: "MX",
        },
      });
    const criada = await pedir();
    expect(criada.status(), await criada.text()).toBe(201);
    const corpo = (await criada.json()) as { data: { organization_id: string; replay: boolean; trial_ends_at: string | null; api_key?: string } };
    const org = corpo.data.organization_id;
    orgs.push(org);
    expect(corpo.data.api_key, "a chave de API foi para o site").toBeUndefined();
    expect(Math.round((Date.parse(corpo.data.trial_ends_at ?? "") - Date.now()) / 86_400_000)).toBe(14);
    const nova = await db.from("organizations").select("created_by, locale, currency, timezone").eq("id", org).single();
    if (nova.error) throw nova.error;
    pessoas.push(nova.data.created_by as string);
    expect(nova.data).toMatchObject({ locale: "es", currency: "MXN", timezone: "America/Mexico_City" });
    expect(await assinaturaDe(org)).toMatchObject({ estado: "trial", plano_id: plano.data.id, provedor: null });
    const outraVez = await pedir();
    expect(outraVez.status()).toBe(200);
    expect(((await outraVez.json()) as { data: { organization_id: string; replay: boolean } }).data).toMatchObject({ organization_id: org, replay: true });

    // O link do e-mail, com um token de verdade (este ambiente não tem servidor de e-mail).
    const pessoa = await ctx.newPage();
    pessoa.setDefaultTimeout(20_000);
    const acesso = await db.auth.admin.generateLink({ type: "recovery", email });
    if (acesso.error) throw acesso.error;
    await seguirLinkDeAcesso(pessoa, `${process.env.NEXT_PUBLIC_APP_URL}/auth/confirm?type=recovery&token_hash=${acesso.data.properties.hashed_token}`);
    await expect(pessoa).toHaveURL(/\/login\/reset/);
    await pessoa.locator("#password").fill(senha);
    await pessoa.locator("#password_confirm").fill(senha);
    await pessoa.locator('button[type="submit"]').click();
    await pessoa.waitForURL(/\/login\?reset=success/);
    await pessoa.locator('input[type="email"]').fill(email);
    await pessoa.locator('input[type="password"]').fill(senha);
    await pessoa.locator('button[type="submit"]').first().click();
    await pessoa.waitForURL(/\/onboarding\//, { timeout: 60_000 });
    await expect(pessoa.getByRole("heading").first()).toBeVisible();
    await pessoa.screenshot({ path: `${EVIDENCIA}/assistente-de-inicio.png`, fullPage: true });

    // ── 3. O fim do teste ───────────────────────────────────────────────────
    const pronta = await db.from("organizations").update({ onboarded_at: new Date().toISOString() }).eq("id", org);
    if (pronta.error) throw pronta.error;
    const assinatura = async (campos: Record<string, unknown>) => {
      const r = await db.from("cobranca_assinaturas").update(campos).eq("organization_id", org);
      if (r.error) throw r.error;
    };
    const aviso = pessoa.getByTestId("aviso-do-fim-do-teste");
    // Faltam 5 dias: a faixa do topo já diz, e nada abre na frente.
    await assinatura({ trial_ate: daquiA(5) });
    await pessoa.goto("/app/inbox");
    await expect(pessoa.getByText("Tu prueba gratis termina en 5 días.")).toBeVisible();
    await expect(aviso).toHaveCount(0);

    await assinatura({ trial_ate: daquiA(2) });
    await pessoa.goto("/app/inbox");
    await expect(aviso).toContainText("Tu prueba gratis termina en 2 días.");
    await pessoa.screenshot({ path: `${EVIDENCIA}/aviso-faltan-2-dias.png` });
    await aviso.getByRole("button", { name: "Más tarde" }).click();
    await expect(aviso).toHaveCount(0);
    await pessoa.reload();
    await expect(pessoa.getByText("Tu prueba gratis termina en 2 días.")).toBeVisible();
    await expect(aviso, "fechado hoje, não volta na mesma sessão").toHaveCount(0);

    // Acabou: o que a rodada da cobrança grava ao passar o teste vencido para a régua.
    await assinatura({ trial_ate: daquiA(-1), estado: "em_atraso", vencida_desde: daquiA(-1) });
    await pessoa.goto("/app/inbox");
    await expect(aviso).toContainText("Tu prueba gratis terminó");
    await pessoa.screenshot({ path: `${EVIDENCIA}/aviso-teste-terminado.png` });
    await aviso.getByRole("link", { name: "Activar mi plan" }).click();
    await pessoa.waitForURL(/\/app\/settings\/billing/);
    await expect(aviso, "não tapa a tela do plano").toHaveCount(0);

    // Assinou nos últimos dias: a 1ª cobrança está agendada, não há o que pedir.
    await assinatura({ trial_ate: daquiA(1), estado: "trial", vencida_desde: null, assinaturas_vivas: 1 });
    await pessoa.goto("/app/inbox");
    await expect(pessoa.getByText("Tu prueba gratis termina en las próximas 24 horas.")).toBeVisible();
    await expect(aviso).toHaveCount(0);
  } catch (e) {
    falhaDoCenario = e;
    throw e;
  } finally {
    await ctx.close();
    try {
      await restaurarChaves(foto);
      for (const id of orgs) {
        await db.from("cobranca_assinaturas").delete().eq("organization_id", id);
        const o = await db.from("organizations").delete().eq("id", id);
        if (o.error) throw o.error;
      }
      const p = await db.from("cobranca_planos").delete().eq("nome", PLANO);
      if (p.error) throw p.error;
      for (const id of pessoas) {
        await db.from("platform_admins").delete().eq("user_id", id);
        const u = await db.auth.admin.deleteUser(id);
        if (u.error) throw u.error;
      }
    } catch (e) {
      test.info().annotations.push({ type: "cleanup", description: `limpeza incompleta: ${e instanceof Error ? e.message : String(e)}` });
      if (!falhaDoCenario) throw e;
    }
  }
});
