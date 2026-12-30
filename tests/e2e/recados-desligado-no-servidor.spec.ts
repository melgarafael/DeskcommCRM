/**
 * Canal de recados DESLIGADO NO ARQUIVO DE CONFIGURAÇÃO — prova pela TELA (J79.1, DoD item 12).
 *
 * O produto traz as chaves do mantenedor, então o canal nasce ligado. A promessa
 * de quem não o quer é uma linha no `.env`: `RECADOS_GERAL=desligado`. Ela é
 * medida de quem MAIS veria — o dono do servidor:
 *
 * 1. nenhuma faixa e nenhum ícone em quatro telas, e o navegador não faz NENHUM
 *    pedido a `/api/v1/system/recados*`; o cartão do hub de Configurações diz
 *    "Desligado no servidor";
 * 2. `/app/settings/recados` existe e diz a verdade: as chaves desligadas e
 *    travadas, e a frase de que o sistema não busca o arquivo;
 * 3. a tela não religa o que o servidor desligou: o pedido toma 409
 *    `recados_travado_pelo_servidor`, e nenhuma busca saiu.
 *
 * É também o ambiente da suíte inteira (`scripts/gerar-env-e2e.sh`): com o canal
 * ligado, a faixa de estreia entraria em toda tela do dono e mudaria o que as
 * outras specs medem. O canal LIGADO se mede em `recados-canal-ativo.spec.ts`.
 *
 * Sem `RECADOS_GERAL=desligado` no ambiente o servidor nasceu com o canal
 * ligado, e o arquivo inteiro pula: ali o que esta spec afirma é falso por
 * construção, não por defeito.
 */
import { esperarARevelacaoNasCargas, expect, test, type Page } from "./helpers/test";

import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const API = "/api/v1/system/recados";
const TELA = "/app/settings/recados";

test.skip(
  (process.env.RECADOS_GERAL ?? "").trim() !== "desligado",
  "Sem RECADOS_GERAL=desligado no ambiente, este servidor nasceu com o canal LIGADO. O desligamento se mede no servidor do CI.",
);

// Um login por arquivo: o do dono espera a próxima janela do TOTP (código não
// reusável) e custaria até 30 s POR CASO. Mesmo molde de `extensoes-da-instalacao.spec.ts`.
const SESSAO = `/tmp/e2e-sessao-dono-recados-desligado-${process.pid}.json`;

test.describe.configure({ mode: "serial", timeout: 90_000 });
test.use({ storageState: SESSAO });

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  // O dono do servidor é o único que `podeVerRecados` deixa passar: medir com um
  // usuário comum provaria a régua de papel, não o desligamento.
  await afirmarDonoDoServidor(lerCreds().users.dono!.email);
  const contexto = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    storageState: undefined,
  });
  contexto.on("page", esperarARevelacaoNasCargas);
  const page = await contexto.newPage();
  await loginComoDono(page, lerCreds());
  await contexto.storageState({ path: SESSAO });
  await contexto.close();
});

/** Os pedidos da PÁGINA à API de recados (o `page.request` dos testes não passa por aqui). */
function vigiarPedidos(page: Page): string[] {
  const pedidos: string[] = [];
  page.on("request", (pedido) => {
    if (pedido.url().includes(API)) pedidos.push(`${pedido.method()} ${new URL(pedido.url()).pathname}`);
  });
  return pedidos;
}

/** Erro de hidratação do React em produção: `Minified React error #418` (e os irmãos #423/#425). */
function vigiarHidratacao(page: Page): string[] {
  const erros: string[] = [];
  const guardar = (texto: string) => {
    if (/#418|#423|#425|hydrat/i.test(texto)) erros.push(texto.slice(0, 300));
  };
  page.on("console", (mensagem) => {
    if (mensagem.type() === "error") guardar(mensagem.text());
  });
  page.on("pageerror", (erro) => guardar(erro.message));
  return erros;
}

test("o dono não vê faixa nem ícone, o navegador não pede nada à API de recados, e o cartão diz que está desligado no servidor", async ({ page }) => {
  const pedidos = vigiarPedidos(page);
  const hidratacao = vigiarHidratacao(page);

  for (const caminho of ["/app/inbox", "/app/settings", "/app/contacts", "/app/settings/atualizacao"]) {
    await page.goto(caminho);
    // Controle positivo: a casca está na tela e o sino, vizinho do ícone de
    // recados, existe. Sem isto, "não há ícone" passaria numa tela em branco.
    await expect(page.getByTestId("alerts-bell"), `${caminho}: o cabeçalho não montou`).toBeVisible();
    // A hidratação terminou: o que o cliente montaria a mais já teria aparecido.
    await page.waitForLoadState("networkidle");

    await expect(page.locator("#icone-de-recados"), `${caminho}: há ícone de recados no cabeçalho`).toHaveCount(0);
    await expect(page.locator("[data-faixa-de-recado]"), `${caminho}: a faixa de recado foi montada`).toHaveCount(0);
  }

  // O hub de Configurações: o cartão existe (é por ele que se chega à explicação) e diz o estado.
  await page.goto("/app/settings");
  await expect(page.locator(`a[href="${TELA}"]`)).toContainText("Desligado no servidor");
  await page.waitForLoadState("networkidle");

  expect(pedidos, "o navegador pediu a API de recados com o canal desligado no servidor").toEqual([]);
  expect(hidratacao, "erro de hidratação no console").toEqual([]);
});

test("Configurações › Recados mostra as chaves desligadas e travadas, e diz que nada é buscado", async ({ page }) => {
  await page.goto(TELA);
  await expect(page.getByRole("heading", { name: "O que este sistema recebe" })).toBeVisible();
  await expect(page.getByText("Desligado na configuração do servidor.")).toBeVisible();
  await expect(page.getByText(/Este sistema não busca o arquivo de recados\./)).toBeVisible();

  const chaves = page.getByRole("main").getByRole("switch");
  // Controle positivo: há chave na tela. "Todas travadas" passaria com zero chaves.
  expect(await chaves.count()).toBeGreaterThan(0);
  for (const chave of await chaves.all()) {
    await expect(chave).toBeDisabled();
    await expect(chave).not.toBeChecked();
  }
});

test("a tela não religa o que o servidor desligou, e nenhuma busca saiu", async ({ page }) => {
  const religar = await page.request.patch(`${API}/preferencias`, {
    data: { geral: true, avisos: true, oportunidades: true, origem: "configuracoes" },
  });
  expect(religar.status()).toBe(409);
  expect(((await religar.json()) as { error?: { code?: string } }).error?.code).toBe("recados_travado_pelo_servidor");

  const leitura = await page.request.get(API);
  expect(leitura.status()).toBe(200);
  const { data } = (await leitura.json()) as {
    data: {
      preferencias: { geral: boolean; avisos: boolean; oportunidades: boolean; travadas: { geral: boolean } };
      faixa: unknown;
      estado: { ultima_tentativa: string | null };
      recados: unknown[];
    };
  };
  // `avisos` e `oportunidades` vêm com o valor gravado de cada tipo; quem desliga os dois é a geral.
  expect(data.preferencias).toMatchObject({ geral: false, travadas: { geral: true } });
  expect(data.faixa).toBeNull();
  expect(data.recados).toEqual([]);
  // A hora do último pedido que SAIU do servidor: nenhum.
  expect(data.estado.ultima_tentativa).toBeNull();
});
