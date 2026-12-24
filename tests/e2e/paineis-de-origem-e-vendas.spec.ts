import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { loadEnvLocal } from "./helpers/auth";
import { esperarARevelacao, expect, test, type Page } from "./helpers/test";

async function aplicarPeriodo(page: Page, caminho: string, dia: string, botao: string) {
  await expect(page).toHaveURL((url) => url.pathname === caminho);
  await esperarARevelacao(page);
  await page.getByLabel("De", { exact: true }).fill(dia);
  await page.getByLabel("Até", { exact: true }).fill(dia);
  await page.getByRole("button", { name: botao, exact: true }).click();
  await expect(page).toHaveURL((url) =>
    url.pathname === caminho && url.searchParams.get("de") === dia && url.searchParams.get("ate") === dia
  );
}

test("gestor encontra a origem registrada, filtra e abre a ficha do contato", async ({ page }, info) => {
  const env = { ...loadEnvLocal(), ...process.env };
  const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);
  const admin = createClient(url.href, env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const creds = JSON.parse(readFileSync(".e2e-creds.json", "utf8")) as {
    org_id: string;
    password: string;
    users: { manager: { email: string } };
  };
  const metaId = randomUUID();
  const semId = randomUUID();
  const sessao = randomUUID();
  const negocio = randomUUID();
  const venda = randomUUID();
  const outraOrg = randomUUID();
  const outroContato = randomUUID();
  const marcadoEm = "2020-02-10T15:00:00Z";
  const dia = marcadoEm.slice(0, 10);
  try {
    const outra = await admin.from("organizations").insert({
      id: outraOrg, slug: `qa-${outraOrg.slice(0, 8)}`, display_name: "Outra organização QA",
      legal_name: "Outra organização QA", status: "active",
    });
    expect(outra.error).toBeNull();
    const { error } = await admin.from("contacts").insert([
      { id: metaId, organization_id: creds.org_id, name: "Contato atribuído QA", created_at: marcadoEm,
        source_metadata: { ad_platform: "meta_ads", utm_campaign: "Campanha QA", ad_title: "Criativo QA" } },
      { id: semId, organization_id: creds.org_id, name: "Contato sem origem QA", created_at: marcadoEm, source_metadata: {} },
      { id: outroContato, organization_id: outraOrg, name: "Contato de outra organização QA", created_at: marcadoEm,
        source_metadata: { ad_platform: "meta_ads" } },
    ]);
    expect(error).toBeNull();
    const canal = await admin.from("channel_sessions").insert({
      id: sessao, organization_id: creds.org_id, provider: "webchat",
      webchat_public_key: randomUUID(), webhook_secret_encrypted: "qa",
    });
    expect(canal.error).toBeNull();
    const conversas = await admin.from("conversations").insert([metaId, semId].map((contact_id) => ({
      organization_id: creds.org_id, channel_session_id: sessao, contact_id, channel: "webchat", created_at: marcadoEm,
    })));
    expect(conversas.error).toBeNull();
    const funil = await admin.from("crm_stages").select("id,name,pipeline_id,crm_pipelines!inner(is_archived)")
      .eq("organization_id", creds.org_id).eq("is_archived", false).eq("crm_pipelines.is_archived", false)
      .limit(1).single();
    expect(funil.error).toBeNull();
    const ganho = await admin.from("crm_leads").insert({
      id: negocio, organization_id: creds.org_id, contact_id: metaId, title: "Ganho QA",
      stage_id: funil.data?.id, pipeline_id: funil.data?.pipeline_id, status: "won",
      created_at: marcadoEm, closed_at: marcadoEm, currency: "BRL", value_cents: 12500,
    });
    expect(ganho.error).toBeNull();
    const registrada = await admin.from("vendas_registradas").insert({
      id: venda, organization_id: creds.org_id, contact_id: semId,
      data: dia, currency: "BRL", valor_cents: 7500,
    });
    expect(registrada.error).toBeNull();

    await page.goto("/login");
    await page.locator("#email").fill(creds.users.manager.email);
    await page.locator("#password").fill(creds.password);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/app\//);
    await page.goto("/app/analise");
    await page.getByRole("link", { name: /Conversas e vendas/ }).click();
    await aplicarPeriodo(page, "/app/analise/conversas", dia, "Aplicar");
    await expect(page.getByRole("heading", { name: "Funil da jornada de compra" })).toBeVisible();
    // Escopado ao <main>: na troca de período, a árvore anterior pode seguir
    // montada fora dele por um instante, e o getByText solto achava dois
    // cartões "R$ 200,00" (strict mode não espera, reprova na hora).
    await expect(page.getByRole("main").getByText(/R\$\s*200,00/)).toBeVisible();
    await expect(page.getByText("50%", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Baixar CSV" })).toHaveAttribute("download", /^conversas-e-vendas-/);
    // O funil é o da organização: o único negócio do período aparece na etapa em que está.
    await page.goto(`/app/analise/conversas?de=${dia}&ate=${dia}&funil=${funil.data?.pipeline_id}`);
    const cartaoDoFunil = page.getByRole("main").locator("section")
      .filter({ has: page.getByRole("heading", { name: "Funil da jornada de compra" }) });
    await expect(cartaoDoFunil.getByRole("listitem").filter({ hasText: "1 · 100%" })).toContainText(funil.data?.name ?? "");
    await info.attach("conversas-e-vendas", { body: await page.screenshot(), contentType: "image/png" });

    await page.getByRole("link", { name: "Ver leads por origem" }).click();
    await aplicarPeriodo(page, "/app/analise/leads", dia, "Aplicar período");
    await expect(page.getByRole("row", { name: /Contato atribuído QA.*Meta Ads.*Campanha QA/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Contato sem origem QA.*Sem rastreio/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Contato de outra organização QA/ })).toHaveCount(0);
    await info.attach("leads-por-origem", { body: await page.screenshot(), contentType: "image/png" });
    await page.getByRole("navigation", { name: "Filtrar por origem" }).getByRole("link", { name: /Meta Ads/ }).click();
    await expect(page.getByRole("row", { name: /Contato sem origem QA/ })).toHaveCount(0);
    await page.getByRole("link", { name: "Contato atribuído QA" }).click();
    await expect(page).toHaveURL(new RegExp(`/app/contacts/${metaId}`));
  } finally {
    const limpezas = [
      await admin.from("vendas_registradas").delete().eq("organization_id", creds.org_id).eq("id", venda),
      await admin.from("crm_leads").delete().eq("organization_id", creds.org_id).eq("id", negocio),
      await admin.from("conversations").delete().eq("organization_id", creds.org_id).eq("channel_session_id", sessao),
      await admin.from("channel_sessions").delete().eq("organization_id", creds.org_id).eq("id", sessao),
      await admin.from("contacts").delete().eq("organization_id", creds.org_id).in("id", [metaId, semId]),
      await admin.from("contacts").delete().eq("organization_id", outraOrg).eq("id", outroContato),
      await admin.from("organizations").delete().eq("id", outraOrg),
    ];
    for (const { error } of limpezas) expect(error).toBeNull();
  }
});

/**
 * MODO TV DO DESEMPENHO (#6429, #6548), PELA TELA.
 *
 * Organização própria: os números da TV são exatos, sem venda de outra spec.
 * As capturas são a prova pela tela, em `evidence/modo-tv-6548/`: a TV em
 * 1920×1080 com a conta «Somente leitura» (o uso previsto) e o computador em
 * 1280×800 com quem gerencia, da porta no Desempenho até a saída do modo.
 */
test.describe("modo TV do Desempenho", () => {
  test.use({ timezoneId: "America/Sao_Paulo" });

  const PASTA = join(process.cwd(), "evidence/modo-tv-6548");
  const SENHA = "ModoTv!2026#Deskcomm";
  const sufixo = randomUUID().slice(0, 8);
  const org = randomUUID();
  const funil = randomUUID();
  const etapa = randomUUID();
  const setorCentro = randomUUID();
  const setorNorte = randomUUID();
  const pessoas = {
    gestora: { nome: "Gestora da Loja", papel: "manager", idioma: "pt-BR", id: "" },
    tv: { nome: "TV da Loja", papel: "viewer", idioma: "pt-BR", id: "" },
    tvEs: { nome: "TV en Español", papel: "viewer", idioma: "es", id: "" },
    ana: { nome: "Ana Vendedora", papel: "agent", idioma: "pt-BR", id: "" },
    bruno: { nome: "Bruno Vendedor", papel: "agent", idioma: "pt-BR", id: "" },
  };
  const email = (chave: string) => `modo-tv-${chave.toLowerCase()}-${sufixo}@qa.local`;

  function servico() {
    const env = { ...loadEnvLocal(), ...process.env };
    const url = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(url.hostname);
    return createClient(url.href, env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function venda(titulo: string, vendedor: string, centavos: number) {
    const agora = new Date().toISOString();
    const { error } = await servico().from("crm_leads").insert({
      organization_id: org, pipeline_id: funil, stage_id: etapa, title: titulo, status: "won",
      owner_user_id: vendedor, value_cents: centavos, currency: "BRL", created_at: agora, closed_at: agora,
    });
    if (error) throw new Error(`venda ${titulo}: ${error.message}`);
  }

  async function entrar(page: Page, chave: keyof typeof pessoas) {
    await page.goto("/login");
    await page.locator("#email").fill(email(chave));
    await page.locator("#password").fill(SENHA);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/app\//, { timeout: 30_000 });
  }

  /** A TV cobre a janela inteira e nada sai pela lateral. */
  async function cobreAJanela(page: Page, largura: number, altura: number) {
    const tv = page.getByTestId("modo-tv");
    expect(await tv.boundingBox()).toMatchObject({ x: 0, y: 0, width: largura, height: altura });
    expect(await tv.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  }

  test.beforeAll(async () => {
    const admin = servico();
    for (const [chave, pessoa] of Object.entries(pessoas)) {
      const { data, error } = await admin.auth.admin.createUser({
        email: email(chave), password: SENHA, email_confirm: true,
        user_metadata: { full_name: pessoa.nome, locale: pessoa.idioma },
      });
      if (error || !data.user) throw error ?? new Error(`sem usuário ${chave}`);
      pessoa.id = data.user.id;
    }
    const agora = new Date().toISOString();
    const dia = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
    const base = { organization_id: org };
    const passos: Array<[string, Record<string, unknown> | Array<Record<string, unknown>>]> = [
      ["organizations", {
        id: org, slug: `modo-tv-${sufixo}`, display_name: "Rede Modo TV", legal_name: "Rede Modo TV",
        status: "active", timezone: "America/Sao_Paulo", currency: "BRL", onboarded_at: agora,
      }],
      ["user_organizations", Object.values(pessoas).map((p) => ({
        ...base, user_id: p.id, role: p.papel, accepted_at: agora,
      }))],
      ["crm_pipelines", { ...base, id: funil, name: "Vendas", slug: `modo-tv-${sufixo}` }],
      ["crm_stages", { ...base, id: etapa, pipeline_id: funil, name: "Fechamento", slug: "fechamento", position: 1000 }],
      ["attendant_sectors", [
        { ...base, id: setorCentro, name: "Loja Centro" },
        { ...base, id: setorNorte, name: "Loja Norte" },
      ]],
      ["attendant_sector_members", [
        { ...base, sector_id: setorCentro, user_id: pessoas.ana.id },
        { ...base, sector_id: setorNorte, user_id: pessoas.bruno.id },
      ]],
      ["crm_metas", [
        { ...base, periodo: `${dia.slice(0, 7)}-01`, indicador: "valor_vendido", vendedor_id: pessoas.ana.id, alvo: 1_000_000 },
        { ...base, periodo: `${dia.slice(0, 7)}-01`, indicador: "vendas_ganhas", vendedor_id: pessoas.bruno.id, alvo: 4 },
      ]],
    ];
    for (const [tabela, linhas] of passos) {
      const { error } = await admin.from(tabela).insert(linhas);
      if (error) throw new Error(`${tabela}: ${error.message}`);
    }
    await venda("Venda da Ana", pessoas.ana.id, 400_000);
    await venda("Venda do Bruno 1", pessoas.bruno.id, 100_000);
    await venda("Venda do Bruno 2", pessoas.bruno.id, 100_000);
  });

  test.afterAll(async () => {
    const admin = servico();
    const erros: string[] = [];
    for (const tabela of ["crm_leads", "crm_metas", "crm_stages", "crm_pipelines"]) {
      const { error } = await admin.from(tabela).delete().eq("organization_id", org);
      if (error) erros.push(`${tabela}: ${error.message}`);
    }
    const { error } = await admin.from("organizations").delete().eq("id", org);
    if (error) erros.push(`organizations: ${error.message}`);
    for (const { id } of Object.values(pessoas).filter((p) => p.id)) {
      const { error: erroDoUsuario } = await admin.auth.admin.deleteUser(id);
      if (erroDoUsuario) erros.push(`auth.users: ${erroDoUsuario.message}`);
    }
    expect(erros, "limpeza do modo TV").toEqual([]);
  });

  test("no computador, quem gerencia abre pelo Desempenho, confere os números e sai", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await entrar(page, "gestora");
    await page.goto("/app/metrics");
    const porta = page.getByRole("link", { name: "Abrir modo TV", exact: true });
    await expect(porta).toBeVisible({ timeout: 30_000 });
    await esperarARevelacao(page);
    await page.screenshot({ path: join(PASTA, "desempenho-1280-pt.png") });

    await porta.click();
    await expect(page).toHaveURL(/\/app\/metrics\?modo=tv$/, { timeout: 30_000 });
    const tv = page.getByTestId("modo-tv");
    await expect(tv.getByRole("heading", { level: 1, name: "Modo TV" })).toBeVisible({ timeout: 30_000 });
    // Conta que não é «Somente leitura»: a TV avisa.
    await expect(tv.locator("[data-aviso-papel]")).toBeVisible();

    const centro = tv.locator('[data-meta-loja="Loja Centro"]');
    await expect(centro.locator("[data-meta-vendido]")).toHaveText(/R\$\s*4\.000,00/);
    await expect(centro.locator("[data-meta-alvo]")).toHaveText(/R\$\s*10\.000,00/);
    await expect(centro.locator("[data-meta-percentual]")).toHaveText("40%");
    const norte = tv.locator('[data-meta-loja="Loja Norte"]');
    await expect(norte.locator("[data-meta-vendido]")).toHaveText("2");
    await expect(norte.locator("[data-meta-alvo]")).toHaveText("4");
    await expect(norte.locator("[data-meta-percentual]")).toHaveText("50%");
    await expect(tv.getByTestId("tv-ranking").getByRole("listitem")).toHaveText([/Ana Vendedora/, /Bruno Vendedor/]);

    // A rota do painel «Meta do mês» devolve os mesmos números das lojas.
    const resposta = await page.request.get("/api/v1/metrics/metas");
    expect(resposta.ok(), await resposta.text()).toBe(true);
    const { data } = (await resposta.json()) as {
      data: { lojas: Array<{ loja_nome: string; realizado: number; alvo: number; percentual: number }> };
    };
    expect(
      data.lojas.map((l) => [l.loja_nome, l.realizado, l.alvo, l.percentual]).sort(),
    ).toEqual([["Loja Centro", 400_000, 1_000_000, 40], ["Loja Norte", 2, 4, 50]]);

    await cobreAJanela(page, 1280, 800);
    await page.screenshot({ path: join(PASTA, "modo-tv-1280-pt.png") });
    // O que fica abaixo da dobra no computador também precisa ser alcançável.
    await tv.getByTestId("tv-hoje").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(PASTA, "modo-tv-1280-pt-fim.png") });

    await tv.getByRole("link", { name: "Sair do modo TV", exact: true }).click();
    await expect(page).toHaveURL(/\/app\/metrics$/, { timeout: 30_000 });
    await expect(page.getByTestId("modo-tv")).toHaveCount(0);
  });

  test("na TV, a conta «Somente leitura» vê a organização e a venda nova entra sozinha", async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await entrar(page, "tv");
    await page.goto("/app/metrics?modo=tv");
    const tv = page.getByTestId("modo-tv");
    await expect(tv.getByRole("heading", { level: 1, name: "Modo TV" })).toBeVisible({ timeout: 30_000 });
    await expect(tv.locator("[data-aviso-papel]")).toHaveCount(0);
    // Só leitura: nada para apertar nem preencher.
    await expect(tv.locator("button, input, select, textarea")).toHaveCount(0);
    await expect(tv.locator('[data-meta-loja="Loja Centro"] [data-meta-percentual]')).toHaveText("40%");
    const vendasDeHoje = tv.locator('[data-hoje="vendas"]');
    await expect(vendasDeHoje).toContainText("3");
    await cobreAJanela(page, 1920, 1080);
    await page.screenshot({ path: join(PASTA, "modo-tv-1920-pt.png") });

    // Sem tocar na página: a atualização de 20 s traz a venda.
    await venda("Venda nova da Ana", pessoas.ana.id, 200_000);
    await expect(vendasDeHoje).toContainText("4", { timeout: 60_000 });
    await expect(tv.locator('[data-meta-loja="Loja Centro"] [data-meta-percentual]')).toHaveText("60%");
    await page.screenshot({ path: join(PASTA, "modo-tv-1920-pt-venda-nova.png") });
  });

  test("em espanhol, a TV também cabe em 1920×1080", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await entrar(page, "tvEs");
    await page.goto("/app/metrics?modo=tv");
    await expect(page.getByTestId("tv-metas").getByRole("heading", { name: "Meta del mes por tienda" })).toBeVisible({
      timeout: 30_000,
    });
    await cobreAJanela(page, 1920, 1080);
    await page.screenshot({ path: join(PASTA, "modo-tv-1920-es.png") });
  });
});
