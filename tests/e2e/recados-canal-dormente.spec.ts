/**
 * Canal de recados DORMENTE — prova pela TELA (J79.1, DoD item 12).
 *
 * Nesta versão o canal sai sem chave pública embutida (`CHAVES_EMBUTIDAS`, em
 * `lib/recados/chaves.ts`, é vazia): nada aparece e nada é pedido. A promessa
 * é medida de quem MAIS veria se o canal estivesse ativo — o dono do servidor:
 *
 * 1. nenhuma faixa e nenhum ícone em quatro telas, nenhum cartão no hub de
 *    Configurações, e o navegador não faz NENHUM pedido a
 *    `/api/v1/system/recados*`;
 * 2. `/app/settings/recados` mostra a página de não encontrada (a tela não
 *    confirma nem que existe);
 * 3. as cinco rotas respondem 403 `forbidden`, inclusive ao dono.
 *
 * Roda no CI como ele é: só o `.env.e2e` padrão e os seeds de sempre.
 *
 * ⚠️ O dia em que a chave real for embutida (o PR da cerimônia de chaves), esta
 * spec REPROVA — de propósito. Ela é a afirmação "esta versão é dormente"; quem
 * acorda o canal a aposenta no mesmo PR e põe `recados-canal-ativo.spec.ts`
 * no lugar.
 *
 * Com `RECADOS_CHAVE_PUBLICA` no ambiente o servidor nasceu ATIVO (é a bancada
 * de `recados-canal-ativo.spec.ts`), e o arquivo inteiro pula: ali o que esta
 * spec afirma é falso por construção, não por defeito.
 */
import { esperarARevelacaoNasCargas, expect, test, type Page } from "./helpers/test";

import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const API = "/api/v1/system/recados";
const TELA = "/app/settings/recados";

test.skip(
  (process.env.RECADOS_CHAVE_PUBLICA ?? "").trim() !== "",
  "RECADOS_CHAVE_PUBLICA está no ambiente: este servidor nasceu com o canal ATIVO. O canal dormente se mede num servidor sem chave (o do CI).",
);

// Um login por arquivo: o do dono espera a próxima janela do TOTP (código não
// reusável) e custaria até 30 s POR CASO. Mesmo molde de `extensoes-da-instalacao.spec.ts`.
const SESSAO = `/tmp/e2e-sessao-dono-recados-dormente-${process.pid}.json`;

test.describe.configure({ mode: "serial", timeout: 90_000 });
test.use({ storageState: SESSAO });

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  // O dono do servidor é quem `podeVerRecados` deixaria passar com o canal ativo:
  // medir com um usuário comum provaria a régua de papel, não a dormência.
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

test("o dono não vê faixa, ícone nem cartão, e o navegador não pede nada à API de recados", async ({ page }) => {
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

  // O hub de Configurações: a seção "Sua conta" existe, e o cartão "Recados" não.
  await page.goto("/app/settings");
  await expect(page.getByRole("main").getByRole("heading", { name: "Sua conta" })).toBeVisible();
  await expect(page.locator(`a[href="${TELA}"]`), "o hub de Configurações oferece o cartão Recados").toHaveCount(0);
  await page.waitForLoadState("networkidle");

  expect(pedidos, "o navegador pediu a API de recados com o canal dormente").toEqual([]);
  expect(hidratacao, "erro de hidratação no console").toEqual([]);
});

test("/app/settings/recados mostra a página de não encontrada ao dono", async ({ page }) => {
  const pedidos = vigiarPedidos(page);
  await page.goto(TELA);
  // O que a pessoa vê, e não o código HTTP: `/app` responde em fluxo
  // (`app/app/loading.tsx`), então o 200 sai antes de a página chamar `notFound()`.
  await expect(page.getByRole("heading", { name: /^404/ })).toBeVisible();
  // O título da aba também não pode confirmar a tela.
  await expect(page).not.toHaveTitle(/Recados|Notices/);
  // Nada da tela de recados chegou a ser desenhado.
  await expect(page.getByText("O que este sistema recebe")).toHaveCount(0);
  expect(pedidos).toEqual([]);
});

test("as cinco rotas respondem 403 ao dono, antes de ler ou gravar qualquer coisa", async ({ page }) => {
  const chamadas: Array<[string, string, unknown]> = [
    ["GET", API, undefined],
    ["POST", `${API}/estreia`, { evento: "pediu_para_ver" }],
    ["PATCH", `${API}/preferencias`, { geral: true, avisos: true, oportunidades: true, origem: "configuracoes" }],
    ["POST", `${API}/faixa`, { evento: "exibida", ids: ["um-recado"] }],
    ["PATCH", `${API}/marcas`, { marcas: { "um-recado": "visto" } }],
  ];
  for (const [metodo, rota, corpo] of chamadas) {
    const resposta = await page.request.fetch(rota, { method: metodo, data: corpo });
    expect(resposta.status(), `${metodo} ${rota}`).toBe(403);
    const { error } = (await resposta.json()) as { error?: { code?: string } };
    expect(error?.code, `${metodo} ${rota}`).toBe("forbidden");
  }
});
