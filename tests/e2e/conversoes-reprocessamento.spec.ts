import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { expect, test, type Locator, type Page } from "./helpers/test";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoAdmin } from "./helpers/login-admin";

// O segundo login pode aguardar uma janela TOTP inteira antes de testar a tela.
test.describe.configure({ timeout: 60_000 });

const { url, serviceRole } = credenciaisSupabaseDeTeste();
const admin = createClient<Database>(url, serviceRole, { auth: { persistSession: false } });

test("conversões: instalação sem credenciais explica a ausência e permite reprocessar uma pendência", async ({
  page,
}, testInfo) => {
  const creds = await loginComoAdmin(page, lerCreds());
  const { data: users, error: usersError } = await admin.auth.admin.listUsers();
  if (usersError) throw usersError;
  const user = users.users.find((u) => u.email === creds.users.admin!.email);
  if (!user) throw new Error("Admin de teste ausente");
  const { data: membro, error: membroError } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", user.id)
    .limit(1)
    .single();
  if (membroError) throw membroError;
  const org = membro.organization_id;
  const pipeline = randomUUID(),
    stage = randomUUID(),
    lead = randomUUID();
  const titulo = `Venda teste ${lead}`;
  try {
    const { error: p } = await admin.from("crm_pipelines").insert({
      id: pipeline,
      organization_id: org,
      name: "Conversões teste",
      slug: `conversoes-${pipeline.slice(0, 8)}`,
    });
    if (p) throw p;
    const { error: s } = await admin.from("crm_stages").insert({
      id: stage,
      organization_id: org,
      pipeline_id: pipeline,
      name: "Ganho",
      slug: "ganho",
      position: 1,
      is_won: true,
    });
    if (s) throw s;
    const { error: l } = await admin.from("crm_leads").insert({
      id: lead,
      organization_id: org,
      pipeline_id: pipeline,
      stage_id: stage,
      title: titulo,
      status: "won",
      closed_at: new Date().toISOString(),
      value_cents: 15000,
      currency: "BRL",
    });
    if (l) throw l;
    const { error: d } = await admin.from("ad_conversion_dispatches").insert({
      organization_id: org,
      lead_id: lead,
      platform: "google_ads",
      event_name: "Purchase",
      status: "error",
      reason: "sem_conexao",
      value_cents: 15000,
    });
    if (d) throw d;
    await page.goto("/app/settings/conversoes");
    await expect(page.getByRole("heading", { name: "Conversões", exact: true })).toBeVisible();
    await expect(page.getByTestId("google-ads-nao-configurado")).toBeVisible();
    await expect(page.getByText(/Aceite da API não confirma atribuição/)).toBeVisible();
    const linha = page.getByRole("row").filter({ hasText: titulo });
    await expect(linha.getByRole("cell", { name: "Google Ads", exact: true })).toBeVisible();
    const resposta = page.waitForResponse(
      (r) => r.url().endsWith(`/leads/${lead}/conversion/retry`) && r.request().method() === "POST",
    );
    await linha.getByRole("button", { name: "Verificar ou tentar novamente", exact: true }).click();
    expect((await resposta).status()).toBe(200);
    await expect(
      page.getByText("Reprocessamento agendado. Acompanhe o resultado nesta tela.").first(),
    ).toBeVisible();
    const { data: eventos, error: e } = await admin
      .from("event_log")
      .select("id")
      .eq("organization_id", org)
      .eq("entity_id", lead)
      .eq("event_type", "ad_conversion.retry_requested");
    if (e) throw e;
    expect(eventos).toHaveLength(1);
    await page.screenshot({
      path: testInfo.outputPath("conversoes-reprocessamento.png"),
      fullPage: true,
    });
  } finally {
    await admin.from("event_log").delete().eq("organization_id", org).eq("entity_id", lead);
    await admin.from("crm_leads").delete().eq("organization_id", org).eq("id", lead);
    await admin.from("crm_stages").delete().eq("organization_id", org).eq("id", stage);
    await admin.from("crm_pipelines").delete().eq("organization_id", org).eq("id", pipeline);
  }
});

test("regras de etapa da Meta: sem conexão direta, aparecem quando a venda sai pelo canal da conversa", async ({
  page,
}) => {
  const creds = await loginComoAdmin(page, lerCreds());
  const { data: users, error: usersError } = await admin.auth.admin.listUsers();
  if (usersError) throw usersError;
  const user = users.users.find((u) => u.email === creds.users.admin!.email);
  if (!user) throw new Error("Admin de teste ausente");
  const { data: membro, error: membroError } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", user.id)
    .limit(1)
    .single();
  if (membroError) throw membroError;
  const org = membro.organization_id;
  // O caso mede a instalação que reporta SÓ pelo canal: sem conexão direta.
  const { data: conexao, error: erroConexao } = await admin
    .from("ad_platform_connections")
    .select("organization_id")
    .eq("organization_id", org)
    .eq("platform", "meta_ads")
    .maybeSingle();
  if (erroConexao) throw erroConexao;
  expect(conexao, "este caso exige uma organização sem conexão direta com a Meta").toBeNull();
  const { data: linhaOrg, error: erroOrg } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org)
    .single();
  if (erroOrg) throw erroOrg;
  const original = linhaOrg.settings ?? {};
  const objeto = typeof original === "object" && !Array.isArray(original) ? original : {};
  const conversoes = objeto.conversions;
  const comAChave = (ligada: boolean) => ({
    ...objeto,
    conversions: {
      ...(conversoes && typeof conversoes === "object" && !Array.isArray(conversoes)
        ? conversoes
        : {}),
      report_via_channel: ligada,
    },
  });
  const pipeline = randomUUID(),
    stage = randomUUID();
  const etapa = `Orçamento enviado ${stage.slice(0, 8)}`;
  const titulo = page.getByRole("heading", { name: "O que cada etapa do funil informa à Meta" });
  try {
    const { error: p } = await admin.from("crm_pipelines").insert({
      id: pipeline,
      organization_id: org,
      name: "Regras Meta teste",
      slug: `regras-meta-${pipeline.slice(0, 8)}`,
    });
    if (p) throw p;
    const { error: s } = await admin.from("crm_stages").insert({
      id: stage,
      organization_id: org,
      pipeline_id: pipeline,
      name: etapa,
      slug: `orcamento-${stage.slice(0, 8)}`,
      position: 1,
    });
    if (s) throw s;

    // Chave desligada e sem conexão direta: o evento de etapa não tem destino,
    // e a seção não aparece.
    const { error: e1 } = await admin
      .from("organizations")
      .update({ settings: comAChave(false) })
      .eq("id", org);
    if (e1) throw e1;
    await page.goto("/app/settings/conversoes");
    await expect(page.getByRole("heading", { name: "Conversões", exact: true })).toBeVisible();
    await expect(titulo).toHaveCount(0);

    // Chave ligada: o evento de etapa sai pelo canal, e quem opera precisa ver
    // e editar o que cada etapa envia.
    const { error: e2 } = await admin
      .from("organizations")
      .update({ settings: comAChave(true) })
      .eq("id", org);
    if (e2) throw e2;
    await page.reload();
    await expect(titulo).toBeVisible();
    await expect(page.getByText(etapa, { exact: true })).toBeVisible();
    await titulo.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: "evidence/regras-meta-pelo-canal/01-regras-visiveis-sem-conexao-direta.png",
      fullPage: true,
    });
  } finally {
    await admin.from("organizations").update({ settings: original }).eq("id", org);
    await admin.from("crm_stages").delete().eq("organization_id", org).eq("id", stage);
    await admin.from("crm_pipelines").delete().eq("organization_id", org).eq("id", pipeline);
  }
});

/**
 * A captura do cartão de UMA regra, inteiro e sem a barra do topo por cima.
 *
 * O cartão ligado, com os avisos, é mais alto que a janela padrão. O Playwright
 * então fotografa além da janela, e a barra do topo — que é `sticky` — sai
 * desenhada por cima do cartão (foi o que as capturas da bancada mostraram).
 * Duas medidas, e cada uma cobre um caso:
 *  - a janela cresce até o cartão caber, com folga: a foto deixa de ser "além da
 *    janela";
 *  - a barra do topo fica invisível SÓ durante a foto (`style`), para o caso de o
 *    cartão estar encostado no alto da janela, debaixo dela.
 * A largura não muda: o desenho do cartão é o mesmo de quem usa a tela.
 */
async function capturaDoCartao(page: Page, cartao: Locator, caminho: string): Promise<void> {
  const caixa = await cartao.boundingBox();
  if (!caixa) throw new Error("O cartão da regra não está na tela.");
  const janela = page.viewportSize() ?? { width: 1280, height: 720 };
  const alturaNecessaria = Math.ceil(caixa.height) + 240;
  if (alturaNecessaria > janela.height)
    await page.setViewportSize({ width: janela.width, height: alturaNecessaria });
  await cartao.scrollIntoViewIfNeeded();
  await cartao.screenshot({
    path: caminho,
    style: '[data-casca="topo"] { visibility: hidden !important; }',
  });
}

test("regras de etapa da Meta: o evento da página (Lead) se escolhe pela tela, avisa o que custa e sobrevive ao recarregar", async ({
  page,
}) => {
  // Entrar na tela, resolver a organização e criar o funil custam mais que o
  // padrão do arquivo; o que o caso mede (duas gravações e duas recargas) também.
  test.setTimeout(90_000);
  const creds = await loginComoAdmin(page, lerCreds());
  const { data: users, error: usersError } = await admin.auth.admin.listUsers();
  if (usersError) throw usersError;
  const user = users.users.find((u) => u.email === creds.users.admin!.email);
  if (!user) throw new Error("Admin de teste ausente");
  const { data: membro, error: membroError } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", user.id)
    .limit(1)
    .single();
  if (membroError) throw membroError;
  const org = membro.organization_id;
  // Sem conexão direta, `Lead` não tem saída pelo canal da conversa: é o que
  // acende o aviso de "sem saída" que este caso precisa ver na tela.
  const { data: conexao, error: erroConexao } = await admin
    .from("ad_platform_connections")
    .select("organization_id")
    .eq("organization_id", org)
    .eq("platform", "meta_ads")
    .maybeSingle();
  if (erroConexao) throw erroConexao;
  expect(conexao, "este caso exige uma organização sem conexão direta com a Meta").toBeNull();
  const { data: linhaOrg, error: erroOrg } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", org)
    .single();
  if (erroOrg) throw erroOrg;
  const original = linhaOrg.settings ?? {};
  const objeto = typeof original === "object" && !Array.isArray(original) ? original : {};
  const conversoes = objeto.conversions;
  const comAVendaPeloCanal = {
    ...objeto,
    conversions: {
      ...(conversoes && typeof conversoes === "object" && !Array.isArray(conversoes)
        ? conversoes
        : {}),
      report_via_channel: true,
    },
  };
  const pipeline = randomUUID(),
    stage = randomUUID();
  const etapa = `Orçamento enviado ${stage.slice(0, 8)}`;
  const lerRegra = async () => {
    const { data, error } = await admin
      .from("meta_ads_conversion_rules")
      .select("enabled, meta_event, meta_event_da_pagina")
      .eq("organization_id", org)
      .eq("stage_id", stage)
      .maybeSingle();
    if (error) throw error;
    return data;
  };
  try {
    const { error: p } = await admin.from("crm_pipelines").insert({
      id: pipeline,
      organization_id: org,
      name: "Regras Meta teste",
      slug: `regras-meta-${pipeline.slice(0, 8)}`,
    });
    if (p) throw p;
    const { error: s } = await admin.from("crm_stages").insert({
      id: stage,
      organization_id: org,
      pipeline_id: pipeline,
      name: etapa,
      slug: `orcamento-${stage.slice(0, 8)}`,
      position: 1,
    });
    if (s) throw s;
    const { error: e1 } = await admin
      .from("organizations")
      .update({ settings: comAVendaPeloCanal })
      .eq("id", org);
    if (e1) throw e1;

    await page.goto("/app/settings/conversoes");
    const regra = page.getByTestId(`regra-meta-${stage}`);
    const escolha = regra.getByLabel("Para quem veio pela página do anúncio");
    // A página tem outro "Salvar regras" (o do Google): o botão certo é o do cartão da Meta.
    const salvar = page
      .getByTestId("regras-meta-por-etapa")
      .getByRole("button", { name: "Salvar regras", exact: true });
    const avisoDeCusto = page.getByTestId(`aviso-evento-pagina-${stage}`);
    const avisoSemSaida = page.getByTestId(`aviso-evento-pagina-fora-do-canal-${stage}`);
    const avisoDoEventoPrincipal = page.getByTestId(`aviso-evento-fora-do-canal-${stage}`);
    await expect(regra.getByText(etapa, { exact: true })).toBeVisible();

    // A escolha só existe com a etapa ligada e nasce em "O mesmo evento", sem aviso:
    // quem não mexe continua com o comportamento de hoje.
    await regra.getByRole("switch", { name: "Enviar evento à Meta nesta etapa" }).click();
    await expect(escolha).toHaveValue("");
    await expect(avisoDeCusto).toHaveCount(0);
    await expect(avisoSemSaida).toHaveCount(0);

    // Lead: a tela avisa NO ATO o que custa (menos volume, mais longe do clique) e que,
    // sem conexão direta, esse evento não tem por onde sair. O evento principal da etapa
    // segue pelo canal, e o aviso dele não acende.
    await escolha.selectOption({ value: "Lead" });
    await expect(avisoDeCusto).toBeVisible();
    // Auditoria do P3 (achado 1): a tela diz qual origem vale.
    await expect(avisoDeCusto).toContainText("origem do primeiro contato do cliente com o anúncio");
    await expect(avisoSemSaida).toBeVisible();
    await expect(avisoSemSaida).toContainText("não sai pelo canal da conversa");
    // Auditorias do P3: voltar ao mesmo evento só vale para os próximos movimentos; o
    // que já ficou parado depende da conexão direta e, com ela ligada, o botão do
    // Histórico pede uma nova tentativa.
    await expect(avisoSemSaida).toContainText("vale só para os próximos movimentos");
    await expect(avisoSemSaida).toContainText("depende da conexão direta da Meta");
    await expect(avisoSemSaida).toContainText(
      "use o botão “Verificar ou tentar novamente”, no Histórico de envios, para pedir uma nova tentativa",
    );
    await expect(avisoDoEventoPrincipal).toHaveCount(0);
    await capturaDoCartao(
      page,
      regra,
      "evidence/5190-lead-pela-pagina/01-lead-escolhido-com-os-avisos.png",
    );

    // Salvar grava a coluna nova; o evento principal continua sendo um da lista de sempre.
    await salvar.click();
    await expect
      .poll(lerRegra, { timeout: 15_000 })
      .toMatchObject({ enabled: true, meta_event_da_pagina: "Lead" });
    expect((await lerRegra())?.meta_event, "o evento principal nunca vira Lead").not.toBe("Lead");

    // Recarregar traz a mesma escolha e os mesmos avisos.
    await page.reload();
    await expect(regra).toBeVisible();
    await expect(escolha).toHaveValue("Lead");
    await expect(avisoDeCusto).toBeVisible();
    await expect(avisoSemSaida).toBeVisible();
    await capturaDoCartao(
      page,
      regra,
      "evidence/5190-lead-pela-pagina/02-lead-persistido-apos-recarregar.png",
    );

    // Voltar a "O mesmo evento" tira os avisos e grava vazio: a saída é pela tela.
    await escolha.selectOption({ label: "O mesmo evento" });
    await expect(avisoDeCusto).toHaveCount(0);
    await expect(avisoSemSaida).toHaveCount(0);
    await salvar.click();
    await expect
      .poll(async () => (await lerRegra())?.meta_event_da_pagina, { timeout: 15_000 })
      .toBeNull();
    await page.reload();
    await expect(regra).toBeVisible();
    await expect(escolha).toHaveValue("");
    await expect(avisoDeCusto).toHaveCount(0);
    await capturaDoCartao(
      page,
      regra,
      "evidence/5190-lead-pela-pagina/03-de-volta-ao-mesmo-evento.png",
    );
  } finally {
    // `stage_id` da regra não tem chave estrangeira: apagar a etapa não leva a regra.
    await admin
      .from("meta_ads_conversion_rules")
      .delete()
      .eq("organization_id", org)
      .eq("stage_id", stage);
    await admin.from("organizations").update({ settings: original }).eq("id", org);
    await admin.from("crm_stages").delete().eq("organization_id", org).eq("id", stage);
    await admin.from("crm_pipelines").delete().eq("organization_id", org).eq("id", pipeline);
  }
});

test("captura Google: configure pela tela, recarregue e leve wbraid ao link do WhatsApp", async ({
  page,
}, testInfo) => {
  const creds = await loginComoAdmin(page, lerCreds());
  const { data: users, error: usersError } = await admin.auth.admin.listUsers();
  if (usersError) throw usersError;
  const user = users.users.find((u) => u.email === creds.users.admin!.email);
  if (!user) throw new Error("Admin de teste ausente");
  const { data: membro, error: membroError } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", user.id)
    .limit(1)
    .single();
  if (membroError) throw membroError;
  const org = membro.organization_id;
  // As tabelas de captura são server-only; o browser opera pela action real.
  const db = admin;
  const { data: anterior, error: erroAnterior } = await db
    .from("google_ads_landing_pages")
    .select("*")
    .eq("organization_id", org)
    .maybeSingle();
  if (erroAnterior) throw erroAnterior;
  const click = `teste-${randomUUID()}`;
  let site: ReturnType<typeof createServer> | undefined;
  try {
    await page.goto("/app/settings/conversoes");
    const form = page.getByTestId("captura-google");
    await form.getByLabel("Para qual WhatsApp mandar", { exact: true }).fill("+5511999999999");
    await form
      .getByLabel("Texto que a pessoa vai enviar", { exact: true })
      .fill("Olá! Teste de origem. [ref:{token}]");
    const ligado = form.getByRole("switch", { name: "Endereço de captura ligado", exact: true });
    if ((await ligado.getAttribute("aria-checked")) !== "true") await ligado.click();
    await form.getByRole("button", { name: "Salvar endereço de captura", exact: true }).click();
    await expect(page.getByText("Endereço de captura salvo.", { exact: true })).toBeVisible();
    await page.reload();
    await expect(form.getByLabel("Para qual WhatsApp mandar", { exact: true })).toHaveValue(
      "+5511999999999",
    );
    const link = (await form.locator("code").innerText()).trim();
    expect(new URL(link).origin).toBe(new URL(page.url()).origin);
    await page.screenshot({
      path: testInfo.outputPath("conversoes-captura-google.png"),
      fullPage: true,
    });
    // O Playwright só chama o handler para a PRIMEIRA URL de uma cadeia de
    // redirect: um route em wa.me não pega o salto do 302 e o navegador ia ao
    // WhatsApp real. Intercepta o endereço de captura, executa o endpoint de
    // verdade sem seguir o redirect e lê o destino pelo Location.
    let destino = "";
    await page.route(
      (url) => url.href.startsWith(`${link}?`),
      async (route) => {
        const resposta = await route.fetch({ maxRedirects: 0 });
        destino = resposta.headers()["location"] ?? "";
        await route.fulfill({
          status: 200,
          contentType: "text/html",
          body: "<h1>Destino WhatsApp de teste</h1>",
        });
      },
    );
    // Cinto: nenhuma execução do CI abre o WhatsApp real. São dois destinos
    // possíveis — o `wa.me` do celular e o `web.whatsapp.com` do computador — e
    // o CI roda em Chromium de desktop, que agora cai no segundo (#5352).
    await page.context().route("https://wa.me/**", (route) => route.abort());
    await page.context().route("https://web.whatsapp.com/**", (route) => route.abort());
    const snippet = await page.getByTestId("script-do-site").locator("code").innerText();
    // Um documento criado só com route.fulfill não tem endereço de rede real:
    // o Chromium pode impedir que ele carregue o script no loopback do app.
    // Duas origens HTTP reais exercitam a instalação externa sem dispensar CORS.
    site = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head>${snippet}</head><body><h1>Site de teste</h1><a href="/produto">Ver produto</a><a id="whatsapp" href="https://wa.me/5511999999999">WhatsApp</a></body></html>`,
      );
    });
    await new Promise<void>((resolve, reject) => {
      site!.once("error", reject);
      site!.listen(0, "127.0.0.1", resolve);
    });
    const address = site.address();
    if (!address || typeof address === "string") throw new Error("Site de teste sem porta");
    const asset = page.waitForResponse(
      (response) => response.url() === new URL("/rastreio/v1.js", link).href,
    );
    await page.goto(`http://127.0.0.1:${address.port}/?wbraid=${click}&email=nao-capturar`);
    expect((await asset).status()).toBe(200);
    await expect(page.locator("#whatsapp")).toHaveAttribute("href", `${link}?wbraid=${click}`);
    await page.getByRole("link", { name: "Ver produto", exact: true }).click();
    await expect(page.locator("#whatsapp")).toHaveAttribute("href", `${link}?wbraid=${click}`);
    await page.screenshot({
      path: testInfo.outputPath("script-site-origem-preservada.png"),
      fullPage: true,
    });
    await page.getByRole("link", { name: "WhatsApp", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Destino WhatsApp de teste", exact: true }),
    ).toBeVisible();
    // O Chromium do Playwright se declara navegador de computador: o destino é
    // o WhatsApp Web, direto, sem a página intermediária do `wa.me` (#5352). Se
    // alguém voltar a rota para o `wa.me` fixo, esta asserção reprova — é ela
    // que separa "abriu o WhatsApp" de "abriu o WhatsApp certo para este
    // aparelho".
    const alvo = new URL(destino);
    expect(alvo.origin).toBe("https://web.whatsapp.com");
    expect(alvo.pathname).toBe("/send");
    expect(alvo.searchParams.get("phone")).toBe("5511999999999");
    const texto = alvo.searchParams.get("text");
    const token = texto?.match(/\[ref:([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})\]/)?.[1];
    expect(token).toBeTruthy();
    const { data: ref, error } = await db
      .from("google_ads_click_refs")
      .select("gclid,wbraid")
      .eq("organization_id", org)
      .eq("token", token!)
      .single();
    if (error) throw error;
    expect(ref).toEqual({ gclid: null, wbraid: click });
  } finally {
    if (site?.listening) {
      await new Promise<void>((resolve, reject) =>
        site!.close((error) => (error ? reject(error) : resolve())),
      );
    }
    await db.from("google_ads_click_refs").delete().eq("organization_id", org).eq("wbraid", click);
    if (anterior) await db.from("google_ads_landing_pages").upsert(anterior);
    else await db.from("google_ads_landing_pages").delete().eq("organization_id", org);
  }
});

test("links nomeados: cadastro pela tela, captura pública e desativação", async ({
  page,
}, testInfo) => {
  const creds = await loginComoAdmin(page, lerCreds());
  const { data: users, error: ue } = await admin.auth.admin.listUsers();
  if (ue) throw ue;
  const user = users.users.find((u) => u.email === creds.users.admin!.email);
  if (!user) throw new Error("Admin de teste ausente");
  const { data: member, error: me } = await admin
    .from("user_organizations")
    .select("organization_id")
    .eq("user_id", user.id)
    .limit(1)
    .single();
  if (me) throw me;
  const org = member.organization_id,
    name = `Link e2e ${randomUUID()}`;
  let id: string | undefined;
  try {
    await page.goto("/app/settings/conversoes?aba=links");
    const pane = page.getByTestId("links-rastreaveis");
    await pane.getByLabel("Nome", { exact: true }).fill(name);
    await pane.getByLabel("WhatsApp com código do país").fill("+5511999999999");
    await pane.getByLabel("Mensagem inicial").fill("Olá teste de link");
    await pane.getByRole("button", { name: "Salvar link", exact: true }).click();
    await expect(page.getByText("Link salvo.", { exact: true })).toBeVisible();
    await page.reload();
    const row = pane.getByRole("row").filter({ hasText: name });
    await row.getByRole("button", { name: "Editar", exact: true }).click();
    await expect(pane.getByLabel("Nome", { exact: true })).toHaveValue(name);
    const { data: link, error: le } = await admin
      .from("ad_tracking_links")
      .select("id")
      .eq("organization_id", org)
      .eq("name", name)
      .single();
    if (le) throw le;
    id = link.id;
    const response = await page.request.get(`/api/v1/rastreio/${id}?wbraid=e2e-${id}`, {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(302);
    const dest = new URL(response.headers().location!);
    expect(dest.origin).toBe("https://wa.me");
    expect(dest.searchParams.get("text")).toMatch(/^Olá teste de link \[ref:[2-9A-HJ-NP-Z]{6}\]$/);
    await pane.getByLabel("Link ativo", { exact: true }).uncheck();
    await pane.getByRole("button", { name: "Salvar link", exact: true }).click();
    await expect(
      pane.getByText("Este link está desativado e não abre o WhatsApp. Ative e salve para usar.", {
        exact: true,
      }),
    ).toBeVisible();
    expect((await page.request.get(`/api/v1/rastreio/${id}`, { maxRedirects: 0 })).status()).toBe(
      404,
    );
    await page.screenshot({ path: testInfo.outputPath("links-rastreaveis.png"), fullPage: true });
  } finally {
    if (id) {
      await admin
        .from("google_ads_click_refs")
        .delete()
        .eq("organization_id", org)
        .eq("tracking_link_id", id);
      await admin.from("ad_tracking_links").delete().eq("organization_id", org).eq("id", id);
    }
  }
});
