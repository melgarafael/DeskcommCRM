import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
