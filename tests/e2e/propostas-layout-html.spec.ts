/** HTML + arquivos pela tela → storage privado → PDF com os dados do negócio.
 * Sem mock de HTTP, banco ou renderizador. Usa somente Supabase local.
 * Executar com app + proposta_pdf da imagem completa em Docker:
 * pnpm exec playwright test --config=playwright.propostas.config.ts
 */
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { credenciaisSupabaseDeTeste, destinoEhLocal } from "../../scripts/lib/env-de-teste";
import { extractPdfText } from "../../lib/ai/rag/extractors/pdf";
import { test, expect } from "./helpers/test";

interface Creds { org_id: string; password: string; users: Record<string, { email: string }> }
const marca = `html-${Date.now()}`;
const slug = `empresa_${marca}`;
const cliente = (url: string, chave: string) => createClient(url, chave, { auth: { autoRefreshToken: false, persistSession: false } });
let admin: ReturnType<typeof cliente>;
let creds: Creds;
let pipeline = "", contato = "", lead = "", template = "";
let settings: Record<string, unknown>;
let flag: Record<string, unknown> | null;
const imagens: string[] = [];
const evidencia = "evidence/proposta-html-recursos";

test.beforeAll(async () => {
  const env = credenciaisSupabaseDeTeste();
  if (!destinoEhLocal(env.url)) throw new Error("A prova exige Supabase local.");
  if (!existsSync(".e2e-creds.json")) execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/seed-e2e-credentials.ts"]);
  creds = JSON.parse(readFileSync(".e2e-creds.json", "utf8")) as Creds;
  admin = cliente(env.url, env.serviceRole);
  const org = await admin.from("organizations").select("settings").eq("id", creds.org_id).single();
  if (org.error) throw org.error;
  settings = org.data.settings ?? {};
  flag = (await admin.from("platform_config").select("chave,valor,eh_segredo,semeado_do_env").eq("chave", "MODULO_PROPOSTAS").maybeSingle()).data;
  expect((await admin.from("platform_config").upsert({ chave: "MODULO_PROPOSTAS", valor: "ligado", eh_segredo: false, semeado_do_env: false })).error).toBeNull();
  expect((await admin.from("organizations").update({ settings: { ...settings, proposals: { ...(settings.proposals as object ?? {}), enabled: true } } }).eq("id", creds.org_id)).error).toBeNull();
  const p = await admin.from("crm_pipelines").insert({ organization_id: creds.org_id, slug: marca, name: marca }).select("id").single();
  expect(p.error).toBeNull(); pipeline = p.data!.id;
  const s = await admin.from("crm_stages").insert({ organization_id: creds.org_id, pipeline_id: pipeline, name: "Entrada", slug: "entrada", position: 1000 }).select("id").single();
  expect(s.error).toBeNull();
  const c = await admin.from("contacts").insert({ organization_id: creds.org_id, name: "Maria < & Filhos", display_name: "Maria < & Filhos" }).select("id").single();
  expect(c.error).toBeNull(); contato = c.data!.id;
  const l = await admin.from("crm_leads").insert({ organization_id: creds.org_id, pipeline_id: pipeline, stage_id: s.data!.id, contact_id: contato, title: marca }).select("id").single();
  expect(l.error).toBeNull(); lead = l.data!.id;
  const m = await admin.from("proposal_templates").insert({
    organization_id: creds.org_id, slug, nome: `Modelo ${marca}`, version: 1, is_active: true,
    mostrar_itens: false, mostrar_condicoes: false,
    sections: [{ id: "resumo", title: "Resumo", body: "Olá {{client.name}}", required: true, conditional: false }], section_order: ["resumo"],
  }).select("id").single();
  expect(m.error).toBeNull(); template = m.data!.id;
  mkdirSync(evidencia, { recursive: true });
});

test.afterAll(async () => {
  if (!admin || !creds) return;
  if (imagens.length) await admin.storage.from("proposta-layouts").remove(imagens.map((nome) => `${creds.org_id}/${nome}`));
  if (template) await admin.from("proposal_templates").delete().eq("organization_id", creds.org_id).eq("id", template);
  if (lead) await admin.from("crm_leads").delete().eq("organization_id", creds.org_id).eq("id", lead);
  if (contato) await admin.from("contacts").delete().eq("organization_id", creds.org_id).eq("id", contato);
  if (pipeline) {
    await admin.from("crm_stages").delete().eq("organization_id", creds.org_id).eq("pipeline_id", pipeline);
    await admin.from("crm_pipelines").delete().eq("organization_id", creds.org_id).eq("id", pipeline);
  }
  if (settings) await admin.from("organizations").update({ settings }).eq("id", creds.org_id);
  if (flag) await admin.from("platform_config").upsert(flag);
  else await admin.from("platform_config").delete().eq("chave", "MODULO_PROPOSTAS");
});

test("vincular imagem, conferir PDF com negócio e salvar o layout", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await page.locator("#email").fill(creds.users.manager!.email);
  await page.locator("#password").fill(creds.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app(\/|$)/);
  await page.goto("/app/settings/tenant/proposals/modelos");
  await page.getByRole("listitem").filter({ hasText: `Modelo ${marca}` }).getByRole("link", { name: "Editar", exact: true }).click();
  const html = page.getByLabel("Layout HTML personalizado", { exact: true });
  await html.fill('<style>@page {size:A4;margin:20mm} h1{color:#1646a0} img{width:80px}</style><img src="logo.svg"><h1>Proposta comercial</h1><p>{{client.name}}</p><p>{{lead.titulo}}</p>');
  await page.getByLabel("Imagens do layout", { exact: true }).setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#1646a0"/></svg>') });
  await page.getByRole("button", { name: "Vincular imagens ao layout", exact: true }).click();
  await expect(html).toHaveValue(/cid:/);
  const valor = await html.inputValue();
  imagens.push(...[...valor.matchAll(/cid:([a-f0-9-]+\.svg)/g)].map((m) => m[1]!));
  await page.getByRole("textbox", { name: "Buscar negócio para prévia", exact: true }).fill(marca);
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await page.getByLabel("Negócio para prévia", { exact: true }).selectOption(lead);
  const respostaPdf = page.waitForResponse((r) => r.url().endsWith("/api/v1/proposals/previa-html") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Gerar prévia em PDF", exact: true }).click();
  const pdf = await respostaPdf;
  expect(pdf.status()).toBe(200);
  const bytes = await pdf.body();
  writeFileSync(`${evidencia}/previa-com-imagem.pdf`, bytes);
  const texto = await extractPdfText(bytes);
  expect(texto).toContain("Proposta comercial");
  expect(texto).toContain("Maria < & Filhos");
  expect(texto).toContain(marca);
  await expect(page.getByRole("link", { name: "Abrir prévia em PDF", exact: true })).toBeVisible();
  await page.screenshot({ path: `${evidencia}/editor-com-imagem-e-previa.png`, fullPage: true });
  await page.getByRole("button", { name: "Salvar modelo", exact: true }).click();
  await page.waitForURL(/\/modelos\?salvo=/);
  const salvo = await admin.from("proposal_templates").select("layout_html").eq("organization_id", creds.org_id).eq("id", template).single();
  expect(salvo.error).toBeNull();
  expect(salvo.data!.layout_html).toContain("cid:");
  expect(salvo.data!.layout_html).not.toContain("base64");
  await page.goto(`/app/settings/tenant/proposals/modelos/${slug}`);
  await expect(html).toHaveValue(/cid:/);
  await html.fill('<script>alert("x")</script>');
  await page.getByRole("button", { name: "Salvar modelo", exact: true }).click();
  await expect(page.getByText("Elemento não permitido: script.", { exact: true })).toBeVisible();
  await page.screenshot({ path: `${evidencia}/recusa-html-inseguro.png`, fullPage: true });
});
