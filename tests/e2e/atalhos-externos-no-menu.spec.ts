/**
 * Atalhos externos no menu — prova pela TELA (DoD item 12).
 *
 * O administrador da INSTALAÇÃO cadastra em `/admin/marca` até 3 links que
 * aparecem no menu lateral de TODAS as organizações: o caso do revendedor que
 * vende o CRM junto com outro sistema (ou uma central de ajuda, ou um portal de
 * faturas). Esta spec prova o caminho inteiro como um leigo o faria:
 *
 *  - C1: o dono do servidor cadastra "Central de ajuda" →
 *    https://ajuda.exemplo.test; um `viewer` de OUTRA organização (criada aqui,
 *    só com ele) vê o item no computador e no celular, aberto (nome) e
 *    recolhido (inicial num círculo);
 *  - C2: o clique abre um POPUP no endereço exato — o destino é interceptado
 *    com `context.route` (nenhuma requisição sai da máquina) e conferido por
 *    `popup.url()` —, com `target="_blank"`, `rel="noopener noreferrer"` e o
 *    host no `title`;
 *  - C7: sem atalho, nenhum `[data-atalho-externo]` no DOM; com 3 atalhos a
 *    1280×900, o rodapé fixo (Configurações, Ajuda) continua inteiro visível e
 *    os atalhos são alcançáveis rolando a `<nav>`;
 *  - C11: capturas neutras em `evidence/atalhos-externos/`.
 *
 * Toda gravação passa pela TELA (a ação invalida a memória de 30 s do layout):
 * mexer no banco por fora deixaria o menu velho por até 30 s, e a limpeza do fim
 * também é pela tela, para a spec seguinte (`navegacao.spec.ts`, que mede a
 * dobra do menu) encontrar o menu sem atalhos.
 *
 * Pré-requisito: `.e2e-creds.json` (scripts/seed-e2e-credentials.ts), com o
 * `e2e-dono` promovido a `platform_admins`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import * as path from "node:path";

import { createClient } from "@supabase/supabase-js";

import { esperarARevelacaoNasCargas, test, expect, type Browser, type Page } from "./helpers/test";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

const EVIDENCIA = path.join(process.cwd(), "evidence", "atalhos-externos");
mkdirSync(EVIDENCIA, { recursive: true });

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });
const senha = `Local-${randomUUID()}!`;
const viewer = { id: "", email: `atalhos-viewer-${randomUUID()}@invariant.test` };
let orgDoViewer = "";

const AJUDA = { nome: "Central de ajuda", url: "https://ajuda.exemplo.test/" };
const FATURAS = { nome: "Faturas", url: "https://faturas.exemplo.test/" };
const STATUS = { nome: "Status", url: "https://status.exemplo.test/" };

let creds = lerCreds();

// `loginComoDono` espera a virada da janela TOTP entre logins (o servidor recusa
// código repetido), e a espera sozinha passa dos 30 s do teto global.
test.describe.configure({ mode: "serial", timeout: 240_000 });

test.beforeAll(async () => {
  // Só o dono do servidor alcança /admin/marca (quem promove é seed-e2e-system-update).
  await afirmarDonoDoServidor(creds.users.dono!.email);
  const { data, error } = await db.auth.admin.createUser({ email: viewer.email, password: senha, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("usuário não criado");
  viewer.id = data.user.id;
  const org = await db
    .from("organizations")
    .insert({
      slug: `atalhos-${randomUUID()}`,
      legal_name: "Outra empresa",
      display_name: "Outra empresa",
      onboarded_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (org.error) throw org.error;
  orgDoViewer = org.data.id as string;
  const vinculo = await db
    .from("user_organizations")
    .insert({ organization_id: orgDoViewer, user_id: viewer.id, role: "viewer", accepted_at: new Date().toISOString() });
  if (vinculo.error) throw vinculo.error;
});

test.afterAll(async ({ browser }) => {
  // Pela tela: a ação invalida a memória do layout (o banco por fora não).
  const ctx = await browser.newContext();
  ctx.on("page", esperarARevelacaoNasCargas);
  const page = await ctx.newPage();
  await abrirAtalhosDoAdmin(page);
  await gravarAtalhos(page, []);
  await ctx.close();
  if (orgDoViewer) await db.from("organizations").delete().eq("id", orgDoViewer);
  if (viewer.id) await db.auth.admin.deleteUser(viewer.id);
});

async function abrirAtalhosDoAdmin(page: Page): Promise<void> {
  creds = await loginComoDono(page, creds);
  await page.goto("/admin/marca?aba=menu");
  await expect(secaoDosAtalhos(page)).toBeVisible();
}

const secaoDosAtalhos = (page: Page) => page.getByTestId("atalhos-do-menu");

/** Apaga os que houver e cadastra os pedidos, pela tela, e espera o "salvo". */
async function gravarAtalhos(page: Page, atalhos: { nome: string; url: string }[]): Promise<void> {
  const secao = secaoDosAtalhos(page);
  while ((await secao.getByRole("button", { name: "Remover" }).count()) > 0) {
    await secao.getByRole("button", { name: "Remover" }).first().click();
  }
  for (const [i, atalho] of atalhos.entries()) {
    await secao.getByRole("button", { name: "Adicionar atalho" }).click();
    await secao.locator(`#atalho-${i}-nome`).fill(atalho.nome);
    await secao.locator(`#atalho-${i}-url`).fill(atalho.url);
  }
  await secao.getByRole("button", { name: "Salvar atalhos" }).click();
  await expect(page.getByText("Atalhos do menu salvos.")).toBeVisible();
}

async function entrarComoViewer(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(viewer.email);
  await page.locator("#password").fill(senha);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app(?:\/|$)/, { timeout: 60_000 });
}

async function contextoDoViewer(browser: Browser, opcoes: Parameters<Browser["newContext"]>[0] = {}) {
  const ctx = await browser.newContext(opcoes);
  ctx.on("page", esperarARevelacaoNasCargas);
  // O destino nunca é tocado de verdade: o popup é atendido aqui.
  await ctx.route("https://*.exemplo.test/**", (rota) =>
    rota.fulfill({ status: 200, contentType: "text/html", body: "<title>destino</title><p>destino</p>" }),
  );
  const page = await ctx.newPage();
  await entrarComoViewer(page);
  return { ctx, page };
}

const navegacao = (page: Page) => page.getByRole("navigation", { name: "Navegação principal" });

test("C7 (sem atalho): o menu não tem nenhum [data-atalho-externo]", async ({ browser }) => {
  const admin = await browser.newPage();
  esperarARevelacaoNasCargas(admin);
  await abrirAtalhosDoAdmin(admin);
  await gravarAtalhos(admin, []);
  await admin.close();

  const { ctx, page } = await contextoDoViewer(browser, { viewport: { width: 1280, height: 900 } });
  await expect(navegacao(page)).toBeVisible();
  await expect(page.locator("[data-atalho-externo]")).toHaveCount(0);
  await ctx.close();
});

test("C1 + C2: o dono cadastra, e um viewer de outra organização vê e abre o atalho", async ({ browser }) => {
  // ── O dono do servidor cadastra pela tela ──────────────────────────────────
  const admin = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  esperarARevelacaoNasCargas(admin);
  await abrirAtalhosDoAdmin(admin);
  await gravarAtalhos(admin, [AJUDA]);
  await expect(secaoDosAtalhos(admin).getByTestId("atalho-0-host")).toHaveText("ajuda.exemplo.test");
  await secaoDosAtalhos(admin).scrollIntoViewIfNeeded();
  await admin.screenshot({ path: path.join(EVIDENCIA, "1-admin-marca-atalho-cadastrado.png") });
  await admin.close();

  // ── Um viewer de OUTRA organização, no computador, menu aberto ─────────────
  const { ctx, page } = await contextoDoViewer(browser, { viewport: { width: 1280, height: 900 } });
  const item = navegacao(page).locator("[data-atalho-externo]");
  await expect(item).toHaveCount(1);
  await expect(item).toHaveText("Central de ajuda");
  await expect(item).toHaveAttribute("href", AJUDA.url);
  await expect(item).toHaveAttribute("target", "_blank");
  await expect(item).toHaveAttribute("rel", "noopener noreferrer");
  await expect(item).toHaveAttribute("title", "ajuda.exemplo.test");
  await expect(item).toHaveAccessibleName("Central de ajuda (abre em nova aba)");
  await item.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(EVIDENCIA, "2-menu-aberto-computador.png") });

  // C2: o clique abre um popup no endereço exato; a aba do CRM continua.
  const [popup] = await Promise.all([page.waitForEvent("popup"), item.click()]);
  await popup.waitForLoadState();
  expect(popup.url()).toBe(AJUDA.url);
  await popup.close();
  await expect(page).toHaveURL(/\/app(?:\/|$)/);

  // ── Menu recolhido: a inicial num círculo, com o nome no tooltip ───────────
  await ctx.addCookies([{ name: "sidebar_collapsed", value: "1", url: credenciais.appUrl }]);
  await page.reload();
  const recolhido = navegacao(page).locator("[data-atalho-externo]");
  await expect(recolhido).toHaveText("C");
  await expect(recolhido).toHaveAttribute("title", "Central de ajuda — ajuda.exemplo.test");
  await expect(recolhido).toHaveAccessibleName("Central de ajuda (abre em nova aba)");
  await recolhido.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(EVIDENCIA, "3-menu-recolhido-inicial.png") });
  await ctx.close();

  // ── No celular: a gaveta tem o item, e o clique abre o popup ───────────────
  const celular = await contextoDoViewer(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await celular.page.getByRole("button", { name: "Abrir navegação" }).click();
  const naGaveta = celular.page.getByRole("dialog").locator("[data-atalho-externo]");
  await expect(naGaveta).toHaveText("Central de ajuda");
  await naGaveta.scrollIntoViewIfNeeded();
  await celular.page.screenshot({ path: path.join(EVIDENCIA, "4-gaveta-celular.png") });
  const [popupCelular] = await Promise.all([celular.page.waitForEvent("popup"), naGaveta.click()]);
  await popupCelular.waitForLoadState();
  expect(popupCelular.url()).toBe(AJUDA.url);
  await celular.ctx.close();
});

test("C7 (com 3 atalhos a 1280×900): o rodapé fixo segue inteiro e os atalhos são alcançados rolando a nav", async ({ browser }) => {
  const admin = await browser.newPage();
  esperarARevelacaoNasCargas(admin);
  await abrirAtalhosDoAdmin(admin);
  await gravarAtalhos(admin, [AJUDA, FATURAS, STATUS]);
  await admin.close();

  const { ctx, page } = await contextoDoViewer(browser, { viewport: { width: 1280, height: 900 } });
  await expect(navegacao(page).locator("[data-atalho-externo]")).toHaveCount(3);

  // O rodapé fixo (fora da <nav> que rola) continua inteiro dentro da janela.
  const rodape = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Navegação principal"]')!;
    const fixo = nav.nextElementSibling as HTMLElement;
    const r = fixo.getBoundingClientRect();
    return {
      dentro: r.top >= 0 && r.bottom <= window.innerHeight + 1,
      links: [...fixo.querySelectorAll("a")].map((a) => {
        const b = a.getBoundingClientRect();
        return { texto: a.textContent?.trim(), visivel: b.top >= 0 && b.bottom <= window.innerHeight + 1 && b.height > 0 };
      }),
    };
  });
  expect(rodape.dentro, "o rodapé fixo inteiro na janela").toBe(true);
  for (const nome of ["Configurações", "Ajuda"]) {
    expect(rodape.links.find((l) => l.texto?.startsWith(nome))?.visivel, `${nome} visível no rodapé fixo`).toBe(true);
  }

  // Os 3 atalhos são alcançáveis rolando a <nav>.
  for (const nome of ["Central de ajuda", "Faturas", "Status"]) {
    const atalho = navegacao(page).locator("[data-atalho-externo]", { hasText: nome });
    await atalho.scrollIntoViewIfNeeded();
    await expect(atalho).toBeInViewport();
  }
  await page.screenshot({ path: path.join(EVIDENCIA, "5-tres-atalhos-rodape-inteiro.png") });
  await ctx.close();
});
