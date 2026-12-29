/**
 * E2E [P0] — J86: a empresa nova vê o que falta para o agente atender.
 *
 * O caso que doía: número conectado e agente publicado, e a IA muda, porque todo
 * número nasce em modo de teste com a lista vazia. O guia lê isso do banco, leva
 * até Conexões, e o passo se marca sozinho depois que a pessoa libera pela tela.
 * Banco e login reais; nenhum WhatsApp é enviado.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";

import { metadataInicialDoCanal } from "../../lib/ai/elegibilidade/pre-go-live";
import { nomeDaSessaoNovo } from "../../lib/channels/nome-da-sessao";
import { criarPessoa, db, inserir, senha } from "./helpers/cobranca";
import { expect, test } from "./helpers/test";

const EVIDENCIA = "evidence/primeiros-passos";

test("[P0] o guia mostra o que falta, leva até liberar a IA e some quando a pessoa oculta", async ({ page }) => {
  test.setTimeout(180_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const sufixo = randomUUID().slice(0, 8);
  const pessoa = await criarPessoa("guia", sufixo);
  let org: string | null = null;
  try {
    org = await inserir("organizations", {
      slug: `guia-${sufixo}`,
      display_name: `Tienda Guía ${sufixo}`,
      legal_name: `Tienda Guía ${sufixo}`,
      currency: "PYG",
      locale: "es",
      onboarded_at: new Date().toISOString(),
    });
    await db
      .from("user_organizations")
      .insert({ organization_id: org, user_id: pessoa.id, role: "admin", accepted_at: new Date().toISOString() })
      .throwOnError();
    await inserir("channel_sessions", {
      organization_id: org,
      display_name: "Ventas",
      waha_session_name: nomeDaSessaoNovo(org),
      webhook_secret_encrypted: "\\x00",
      metadata: metadataInicialDoCanal(),
      status: "WORKING",
    });

    await page.goto("/login");
    await page.locator("#email").fill(pessoa.email);
    await page.locator("#password").fill(senha);
    await page.locator('form button[type="submit"]').first().click();
    await page.waitForURL(/\/app/);

    // 1. No computador o aviso mora no topo, sem tirar altura da tela, e leva ao guia.
    const noTopo = page.getByTestId("guia-de-inicio-no-topo");
    const faixa = page.getByTestId("faixa-da-guia-de-inicio");
    await expect(noTopo).toHaveText("Primeros pasos: 1 de 5");
    await expect(noTopo).toHaveAttribute("title", "Siguiente: Enséñale tu negocio al agente");
    await expect(faixa).toBeHidden();
    await page.screenshot({ path: `${EVIDENCIA}/aviso-no-topo.png` });
    await noTopo.click();
    await expect(page.getByRole("heading", { level: 1, name: "Primeros pasos" })).toBeVisible();
    await expect(page.getByTestId("progresso-da-guia")).toHaveText("1 de 5");
    await expect(noTopo, "o aviso repetido no próprio guia").toHaveCount(0);

    const passo = (id: string) => page.locator(`[data-passo="${id}"]`);
    await expect(passo("numero")).toHaveAttribute("data-feito", "true");
    await expect(passo("abrir"), "número em modo de teste contou como liberado").toHaveAttribute("data-feito", "false");
    await page.screenshot({ path: `${EVIDENCIA}/guia.png`, fullPage: true });

    // 2. Celular: cabe na largura e os botões têm alvo de toque.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    const botao = await passo("abrir").getByRole("link").boundingBox();
    expect(botao!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `${EVIDENCIA}/guia-celular.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });

    // 3. O passo leva até Conexões; liberar por lá marca o passo sozinho.
    await passo("abrir").getByRole("link", { name: "Habilitar en Conexiones" }).click();
    await page.waitForURL(/\/app\/connections/);
    await page.getByRole("button", { name: "Configurar acceso de la IA" }).click();
    await page.getByRole("button", { name: "Habilitar atención al público" }).click();
    await page.getByRole("alertdialog").getByRole("button").last().click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await page.goto("/app/primeiros-passos");
    await expect(passo("abrir")).toHaveAttribute("data-feito", "true");
    await expect(page.getByTestId("progresso-da-guia")).toHaveText("2 de 5");

    // 4. No celular é uma faixa. Ocultar vale para a empresa, nas duas formas, e
    // sobrevive à recarga; o guia segue acessível.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/app/inbox");
    await expect(faixa).toBeVisible();
    await expect(noTopo).toBeHidden();
    await expect(faixa.getByRole("link", { name: "Primeros pasos: 2 de 5" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${EVIDENCIA}/faixa-celular.png` });
    await faixa.getByRole("button", { name: "Ocultar" }).click();
    await expect(faixa).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await expect(noTopo).toHaveCount(0);
    await page.goto("/app/primeiros-passos");
    await expect(page.getByTestId("progresso-da-guia")).toHaveText("2 de 5");
  } finally {
    if (org) await db.from("organizations").delete().eq("id", org);
    await db.auth.admin.deleteUser(pessoa.id);
  }
});
