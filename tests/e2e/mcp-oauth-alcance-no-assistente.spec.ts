/**
 * A TELA DE AUTORIZAR DIZ O QUE A CONEXÃO ALCANÇA NO ASSISTENTE DE IA.
 *
 * Quem conecta o ChatGPT ou o Claude pelo botão escolhe entre "Somente ler" e
 * "Ler e alterar". Cada opção diz, na própria tela, o que a conexão faz nos
 * assistentes: ler as instruções e o registro do atendimento; preparar e testar
 * rascunho, com publicar seguindo na tela do CRM. É a regra de
 * `lib/mcp/alcance-de-configuracao.ts`, que o servidor MCP aplica à conexão.
 *
 * Esta spec faz o papel do aplicativo só até a tela: registra um cliente, abre
 * a autorização com a sessão de administrador e mede os textos e a forma da
 * tela. Não clica em Permitir: nenhuma conexão é criada. A jornada inteira, com
 * a troca do código e a renovação, está em `mcp-oauth-chatgpt.spec.ts`.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "./helpers/test";

import { lerCreds, loginComoAdmin } from "./helpers/login-admin";

const APP_URL = `http://localhost:${process.env.E2E_PORT ?? "3001"}`;
const EVIDENCIA = join(process.cwd(), "evidence", "mcp-oauth-alcance-no-assistente");
/** O endereço de volta do "aplicativo". Ninguém escuta nele: a spec para na tela. */
const REDIRECT_URI = "http://127.0.0.1:53917/callback";

const LE_O_ASSISTENTE =
  "Ler as instruções dos assistentes de IA, os aprendizados anotados e o registro do que o assistente fez em cada conversa.";
const PREPARA_RASCUNHO =
  "Nos assistentes de IA, preparar e testar rascunhos, que podem mudar as instruções, as ferramentas e o modelo. Publicar, voltar a uma versão anterior e anotar aprendizado continuam sendo feitos por você, na tela do CRM.";

async function registrar(nome: string): Promise<string> {
  const res = await fetch(`${APP_URL}/api/mcp/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: nome,
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function urlDeAutorizacao(clientId: string, scope: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: createHash("sha256").update(randomBytes(48).toString("base64url")).digest("base64url"),
    code_challenge_method: "S256",
    state: `st-${randomBytes(6).toString("hex")}`,
    scope,
    resource: `${APP_URL}/api/mcp`,
  });
  return `${APP_URL}/api/mcp/oauth/authorize?${q.toString()}`;
}

/** Espera a tela de consentimento e devolve o cartão. */
async function telaDeConsentimento(page: Page) {
  await page.waitForURL(/\/oauth\/mcp\/consentir\?/, { timeout: 30_000 });
  const cartao = page.getByTestId("consentimento-mcp");
  await expect(cartao).toBeVisible();
  return cartao;
}

test.beforeAll(() => {
  mkdirSync(EVIDENCIA, { recursive: true });
});

test.describe("OAuth do MCP: a tela de autorizar diz o que a conexão alcança no assistente", () => {
  test.describe.configure({ mode: "serial" });
  test.setTimeout(120_000);

  test("cada opção diz o que a conexão faz nos assistentes, e a tela segue com duas opções e uma caixa", async ({
    page,
  }) => {
    await loginComoAdmin(page, lerCreds());
    const clientId = await registrar("Aplicativo de IA (alcance)");

    await page.goto(urlDeAutorizacao(clientId, "mcp:read mcp:write"));
    const cartao = await telaDeConsentimento(page);

    const leitura = page.getByTestId("consentimento-assistente-leitura");
    const rascunho = page.getByTestId("consentimento-assistente-rascunho");
    await expect(leitura).toHaveText(LE_O_ASSISTENTE);
    await expect(rascunho).toHaveText(PREPARA_RASCUNHO);

    // Cada frase está dentro da opção de que fala.
    await expect(cartao.locator("label", { has: page.getByRole("radio", { name: /Somente ler/ }) })).toContainText(
      LE_O_ASSISTENTE,
    );
    await expect(cartao.locator("label", { has: page.getByRole("radio", { name: /Ler e alterar/ }) })).toContainText(
      PREPARA_RASCUNHO,
    );

    await expect(cartao.getByRole("radio")).toHaveCount(2);
    await expect(cartao.getByRole("checkbox")).toHaveCount(1);

    // As frases cabem no cartão, e o cartão cabe na tela.
    const caixa = await cartao.boundingBox();
    expect(caixa!.width, "o cartão cabe na tela").toBeLessThanOrEqual(page.viewportSize()!.width);
    for (const frase of [leitura, rascunho]) {
      const medida = await frase.boundingBox();
      expect(medida!.x, "a frase começa dentro do cartão").toBeGreaterThanOrEqual(caixa!.x);
      expect(medida!.x + medida!.width, "a frase termina dentro do cartão").toBeLessThanOrEqual(
        caixa!.x + caixa!.width,
      );
    }
    await page.screenshot({ path: join(EVIDENCIA, "01-ler-e-alterar.png"), fullPage: true });
  });

  test("pedido só de leitura: a tela diz o que a conexão lê e não fala de rascunho", async ({ page }) => {
    await loginComoAdmin(page, lerCreds());
    const clientId = await registrar("Aplicativo de IA (alcance, leitura)");

    await page.goto(urlDeAutorizacao(clientId, "mcp:read"));
    const cartao = await telaDeConsentimento(page);

    await expect(page.getByTestId("consentimento-assistente-leitura")).toHaveText(LE_O_ASSISTENTE);
    await expect(page.getByTestId("consentimento-assistente-rascunho")).toHaveCount(0);
    await expect(cartao.getByRole("radio")).toHaveCount(1);
    await page.screenshot({ path: join(EVIDENCIA, "02-somente-ler.png"), fullPage: true });
  });
});
