/**
 * Canal de recados ATIVO — prova pela TELA (J79.2 a J79.9, DoD item 12).
 *
 * ═══ FORA DO CI, E POR QUÊ ═══
 *
 * A suíte do CI roda com o canal desligado (`RECADOS_GERAL=desligado`, gravado
 * por `scripts/gerar-env-e2e.sh`): ligado, ele poria a faixa de estreia em toda
 * tela do dono. E esta spec precisa assinar os arquivos que publica, o que pede
 * um servidor que NASCEU com uma chave pública de teste e uma origem local — a
 * chave do `.env` substitui as embutidas (`lib/recados/chaves.ts`). Isso é do
 * ambiente do `next start`, que uma spec não tem como mudar. Sem as três
 * variáveis abaixo o arquivo inteiro PULA, dizendo quais faltam.
 *
 * ═══ RECEITA ═══
 *
 * 1. Gere um par Ed25519 DESCARTÁVEL (nunca a chave de verdade) e guarde a
 *    privada num arquivo fora do repositório:
 *
 *      node -e '
 *        const c = require("node:crypto"), fs = require("node:fs");
 *        const { privateKey, publicKey } = c.generateKeyPairSync("ed25519");
 *        fs.writeFileSync("/tmp/recados-teste.pem", privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
 *        console.log(publicKey.export({ type: "spki", format: "der" }).toString("base64"));'
 *
 * 2. No `.env.e2e` (o `playwright.config.ts` o publica para a spec, e o servidor
 *    o lê ao nascer), APAGUE a linha `RECADOS_GERAL=desligado` e acrescente:
 *
 *      RECADOS_CHAVE_PUBLICA=<a linha impressa no passo 1>
 *      RECADOS_ORIGEM=http://127.0.0.1:55190/v1/publicado.json
 *      RECADOS_E2E_CHAVE_PRIVADA=/tmp/recados-teste.pem
 *
 *    A porta é livre: é esta spec que sobe, nela, o servidor do arquivo.
 *
 * 3. Suba o app DEPOIS disso (`pnpm e2e:build && pnpm e2e:start`, ou reinicie o
 *    que já estava de pé) e rode:
 *
 *      pnpm exec playwright test recados-canal-ativo
 *
 * 4. Ao terminar, tire as três linhas do `.env.e2e`, devolva `RECADOS_GERAL=desligado`
 *    e apague a chave privada.
 *
 * ═══ COMO A SPEC TROCA O ARQUIVO SEM REINICIAR O SERVIDOR ═══
 *
 * O resultado da busca fica na memória do processo por horas
 * (`lib/recados/busca.ts`). O que a apaga é o próprio produto: com as três
 * chaves desligadas, ler o painel esquece o que foi buscado
 * (`lerPainelDosRecados`, em `lib/recados/painel.ts`). `instalacaoNova()` grava
 * as três como `desligado`, lê o painel como o dono, confere que a memória
 * zerou e só então apaga as linhas `RECADOS_*` — o estado de quem acabou de
 * atualizar.
 *
 * ═══ O QUE FICA NO BANCO DEPOIS ═══
 *
 * As três chaves ficam `desligado`. Num servidor que nasceu com a chave de
 * teste, apagar as linhas devolveria a faixa de estreia a toda tela do dono, e
 * as specs vizinhas que medem a geometria da casca passariam a medir outra
 * coisa.
 */
import { createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import fs from "node:fs";
import http from "node:http";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoAdmin, loginComoDono } from "./helpers/login-admin";
import { esperarARevelacaoNasCargas, expect, test, type Page } from "./helpers/test";
import { afirmarAdminDeTenantPuro, afirmarDonoDoServidor } from "./utils/precondicao";

const API = "/api/v1/system/recados";
const TELA = "/app/settings/recados";
const REPOSITORIO = "https://github.com/melgarafael/DeskcommCRM";
const HORA = 3_600_000;

const CHAVE_PUBLICA = (process.env.RECADOS_CHAVE_PUBLICA ?? "").trim();
const ORIGEM = (process.env.RECADOS_ORIGEM ?? "").trim();
const CAMINHO_DA_PRIVADA = (process.env.RECADOS_E2E_CHAVE_PRIVADA ?? "").trim();

const FALTAM = [
  ["RECADOS_CHAVE_PUBLICA", CHAVE_PUBLICA],
  ["RECADOS_ORIGEM", ORIGEM],
  ["RECADOS_E2E_CHAVE_PRIVADA", CAMINHO_DA_PRIVADA],
]
  .filter(([, valor]) => valor === "")
  .map(([nome]) => nome);

test.skip(
  (process.env.RECADOS_GERAL ?? "").trim() === "desligado",
  "RECADOS_GERAL=desligado está no ambiente: este servidor nasceu com o canal desligado. Apague a linha do `.env.e2e` e suba o app de novo (receita no cabeçalho).",
);
test.skip(
  FALTAM.length > 0,
  `Canal de recados ativo: falta ${FALTAM.join(", ")} no ambiente. O servidor precisa NASCER com a chave de teste e a origem local — a receita está no cabeçalho desta spec.`,
);

// Um login por arquivo: o do dono espera a próxima janela do TOTP.
const SESSAO = `/tmp/e2e-sessao-dono-recados-ativo-${process.pid}.json`;

test.describe.configure({ mode: "serial", timeout: 90_000 });
test.use({ storageState: SESSAO });

// ─────────────────────────── o arquivo de recados ───────────────────────────

interface RecadoDeTeste {
  id: string;
  tipo: "aviso" | "oportunidade";
  gravidade?: "normal" | "critico";
  titulo: string;
  resumo: string;
  corpo: string;
  acao?: { rotulo: string; url: string };
}

const AVISO: RecadoDeTeste = {
  id: "e2e-aviso-correcao",
  tipo: "aviso",
  gravidade: "normal",
  titulo: "Correção importante na fila de mensagens",
  resumo: "A versão 9.9.9 corrige mensagens que ficavam presas na fila de envio.",
  corpo: "A versão 9.9.9 corrige mensagens que ficavam presas na fila de envio.\n\nAtualize quando puder.",
  acao: { rotulo: "Ver a versão 9.9.9", url: `${REPOSITORIO}/releases/tag/v9.9.9` },
};
const OPORTUNIDADE: RecadoDeTeste = {
  id: "e2e-oportunidade-sem-link",
  tipo: "oportunidade",
  titulo: "Programa de criadores de conteúdo",
  resumo: "Quem ensina a usar o sistema pode entrar no programa.",
  corpo: "Quem ensina a usar o sistema pode entrar no programa de criadores.",
};
/** A lista de destinos de oportunidade é vazia nesta versão: com link, o recado é descartado. */
const OPORTUNIDADE_COM_LINK: RecadoDeTeste = {
  ...OPORTUNIDADE,
  id: "e2e-oportunidade-com-link",
  titulo: "Oportunidade com link, que tem de ser descartada",
  acao: { rotulo: "Conhecer", url: "https://parceiro.example/oferta" },
};

let chavePrivada: KeyObject;
let servidor: http.Server;
/** O que o servidor do arquivo entrega agora. */
let publicado = "";
/** Cada pedido que chegou ao servidor do arquivo. */
const pedidos: Array<{ metodo: string; url: string; cabecalhos: http.IncomingHttpHeaders }> = [];

/** Mesma assinatura de `lib/recados/busca.test.ts`: Ed25519 sobre `recados-v1\n` + o conteúdo, como texto. */
function envelope(recados: RecadoDeTeste[]): { assinaturas: { chave: string; assinatura: string }[]; conteudo: string } {
  const agora = Date.now();
  const conteudo = JSON.stringify({
    formato: 1,
    emitido_em: new Date(agora).toISOString(),
    chaves_revogadas: [],
    recados: recados.map((r) => ({
      ...r,
      publicado_em: new Date(agora - HORA).toISOString(),
      expira_em: new Date(agora + 30 * 24 * HORA).toISOString(),
    })),
  });
  const assinatura = sign(null, Buffer.from(`recados-v1\n${conteudo}`), chavePrivada).toString("base64");
  // A chave do `.env` é a `LOCAL` (`lib/recados/chaves.ts`).
  return { assinaturas: [{ chave: "LOCAL", assinatura }], conteudo };
}

function publicar(recados: RecadoDeTeste[]): void {
  publicado = JSON.stringify(envelope(recados));
}

/** Um caractere trocado DEPOIS de assinar: a assinatura deixa de conferir. */
function publicarAdulterado(recados: RecadoDeTeste[]): void {
  const e = envelope(recados);
  const adulterado = e.conteudo.replace("Correção", "Korreção");
  if (adulterado === e.conteudo) throw new Error("a adulteração não mudou o conteúdo");
  publicado = JSON.stringify({ ...e, conteudo: adulterado });
}

// ─────────────────────────── o estado da instalação ───────────────────────────

let cliente: SupabaseClient | undefined;
/** Sob demanda: quem roda sem as variáveis tem de ver o PULO, não um erro de credencial ao carregar o arquivo. */
function db(): SupabaseClient {
  if (!cliente) {
    const credenciais = credenciaisSupabaseDeTeste();
    cliente = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });
  }
  return cliente;
}

async function gravar(valores: Record<string, string>): Promise<void> {
  const { error } = await db().from("platform_config").upsert(
    Object.entries(valores).map(([chave, valor]) => ({ chave, valor, eh_segredo: false, semeado_do_env: false })),
    { onConflict: "chave" },
  );
  if (error) throw new Error(`platform_config: ${error.message}`);
}

const TUDO_DESLIGADO = { RECADOS_GERAL: "desligado", RECADOS_AVISOS: "desligado", RECADOS_OPORTUNIDADES: "desligado" };

/** O estado de quem acabou de atualizar: memória do processo vazia e nenhuma linha `RECADOS_*`. */
async function instalacaoNova(page: Page): Promise<void> {
  await gravar(TUDO_DESLIGADO);
  const resposta = await page.request.get(API);
  expect(resposta.status(), "o dono não conseguiu ler o painel: o servidor nasceu com a chave de teste?").toBe(200);
  const { data } = (await resposta.json()) as { data: { recados: unknown[]; estado: { ultima_tentativa: unknown } } };
  expect(data.recados, "com tudo desligado, o painel ainda traz recado").toHaveLength(0);
  expect(data.estado.ultima_tentativa, "com tudo desligado, a memória do processo não foi apagada").toBeNull();
  const { error } = await db().from("platform_config").delete().like("chave", "RECADOS%");
  if (error) throw new Error(`platform_config: ${error.message}`);
  pedidos.length = 0;
}

/** A estreia já passou e a pessoa pediu para ver: a busca está liberada. */
async function estreiaJaPassou(): Promise<void> {
  const antes = new Date(Date.now() - 2 * HORA).toISOString();
  await gravar({
    RECADOS_AVISO_EXIBIDO_EM: antes,
    RECADOS_APRESENTACAO_VISTA_EM: antes,
    RECADOS_PEDIU_PARA_VER_EM: antes,
  });
}

// ─────────────────────────── a tela ───────────────────────────

const icone = (page: Page) => page.locator("#icone-de-recados");
/** A faixa de recado desenhada (o invólucro `[data-faixa-de-recado]` existe mesmo vazio). */
const faixa = (page: Page) =>
  page.locator('[data-faixa-de-recado] [role="status"], [data-faixa-de-recado] [role="alert"]');
const gaveta = (page: Page) => page.getByRole("dialog");

/**
 * Cada resposta da API de recados a uma ESCRITA da tela, como `MÉTODO rota[:evento] status`.
 * O ícone some e a faixa muda antes de o servidor responder, então a tela sozinha
 * não prova que a escrita foi aceita — e a régua das escritas (a escolha de quem
 * administra exige o código provado na sessão) só se mede no status.
 */
function vigiarEscritas(page: Page): string[] {
  const escritas: string[] = [];
  page.on("response", (resposta) => {
    const pedido = resposta.request();
    if (pedido.method() === "GET" || !resposta.url().includes(API)) return;
    let evento = "";
    try {
      evento = (JSON.parse(pedido.postData() ?? "{}") as { evento?: string }).evento ?? "";
    } catch {
      // corpo que não é JSON: a linha sai sem o evento
    }
    const rota = new URL(resposta.url()).pathname.slice(API.length);
    escritas.push(`${pedido.method()} ${rota}${evento ? `:${evento}` : ""} ${resposta.status()}`);
  });
  return escritas;
}

/** As escritas esperadas chegaram e foram aceitas, e nenhuma outra da tela foi recusada. */
async function afirmarEscritas(escritas: string[], esperadas: string[]): Promise<void> {
  for (const esperada of esperadas) {
    await expect
      .poll(() => escritas, { message: `a tela não gravou "${esperada}", ou o servidor recusou` })
      .toContain(`${esperada} 200`);
  }
  expect(escritas.filter((e) => !e.endsWith(" 200")), "escrita da tela recusada pelo servidor").toEqual([]);
}

/** Onde a pilha de faixas termina e onde o cabeçalho começa, medidos na tela. */
async function medirTopo(page: Page): Promise<{ fimDasFaixas: number; cabecalho: number; outrasFaixas: number }> {
  return page.evaluate(() => {
    const involucro = document.querySelector("[data-faixa-de-recado]");
    const pilha = involucro?.parentElement;
    const cabecalho = document.querySelector('[data-casca="topo"]');
    if (!pilha || !cabecalho) throw new Error("a casca não tem a pilha de faixas ou o cabeçalho");
    return {
      fimDasFaixas: Math.round(pilha.getBoundingClientRect().bottom),
      cabecalho: Math.round(cabecalho.getBoundingClientRect().top),
      outrasFaixas: Array.from(pilha.children).filter(
        (filho) => filho !== involucro && filho.getBoundingClientRect().height > 0,
      ).length,
    };
  });
}

/**
 * Clica no X da faixa e espera o servidor registrar o fechamento. Sem a espera,
 * o `reload` seguinte corta o pedido no meio e a faixa volta — por culpa do teste.
 */
async function fecharAFaixa(page: Page, rota: "estreia" | "faixa"): Promise<void> {
  // O evento vai no corpo, e a mesma rota recebe outro logo antes ("exibida",
  // "aviso_exibido"): esperar só pela rota casava com ESSE, e o `reload` seguinte
  // cortava a resposta do fechamento — a spec reprovava com a tela certa.
  const evento = rota === "estreia" ? "estreia_fechada" : "encerrada";
  const gravado = page.waitForResponse(
    (resposta) =>
      resposta.url().endsWith(`${API}/${rota}`) &&
      resposta.request().method() === "POST" &&
      (resposta.request().postDataJSON() as { evento?: string } | null)?.evento === evento,
  );
  await page.locator("[data-faixa-de-recado]").getByRole("button", { name: "Fechar", exact: true }).click();
  expect((await gravado).status(), `POST ${API}/${rota}`).toBe(200);
}

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(120_000);

  chavePrivada = createPrivateKey(fs.readFileSync(CAMINHO_DA_PRIVADA));
  const publicaDaPrivada = createPublicKey(chavePrivada).export({ type: "spki", format: "der" }).toString("base64");
  expect(
    publicaDaPrivada,
    "RECADOS_E2E_CHAVE_PRIVADA não é o par de RECADOS_CHAVE_PUBLICA: o servidor recusaria todo arquivo",
  ).toBe(CHAVE_PUBLICA);

  const origem = new URL(ORIGEM);
  expect(
    `${origem.protocol}//${origem.hostname}`,
    "RECADOS_ORIGEM tem de apontar para http://127.0.0.1:<porta>/…: é esta spec que serve o arquivo",
  ).toBe("http://127.0.0.1");
  servidor = http.createServer((pedido, resposta) => {
    pedidos.push({ metodo: pedido.method ?? "", url: pedido.url ?? "", cabecalhos: pedido.headers });
    resposta.writeHead(200, { "content-type": "application/json" });
    resposta.end(publicado);
  });
  await new Promise<void>((pronto, falhou) => {
    servidor.once("error", falhou);
    servidor.listen(Number(origem.port), "127.0.0.1", pronto);
  });

  // Marca própria muda os textos e esconde as oportunidades: aqui se mede a marca do produto.
  const { data: marca, error: erroDaMarca } = await db()
    .from("platform_branding")
    .select("app_name, logo_url, logo_path")
    .eq("id", 1)
    .maybeSingle();
  expect(erroDaMarca).toBeNull();
  expect(
    [marca?.app_name, marca?.logo_url, marca?.logo_path].filter((v) => (v ?? "").trim()),
    "precondição: a instalação de teste está com marca própria (outra spec não restaurou /admin/marca)",
  ).toEqual([]);

  await afirmarDonoDoServidor(lerCreds().users.dono!.email);
  const contexto = await browser.newContext({ baseURL: testInfo.project.use.baseURL, storageState: undefined });
  contexto.on("page", esperarARevelacaoNasCargas);
  const page = await contexto.newPage();
  await loginComoDono(page, lerCreds());
  await contexto.storageState({ path: SESSAO });
  await contexto.close();
});

test.afterAll(async () => {
  if (FALTAM.length > 0) return;
  await db().from("platform_config").delete().like("chave", "RECADOS%");
  await gravar(TUDO_DESLIGADO);
  if (!servidor) return;
  // O servidor do app mantém a conexão aberta (keep-alive): sem derrubá-la, o `close` não termina.
  servidor.closeAllConnections();
  await new Promise((fechou) => servidor.close(fechou));
});

test("estreia: a faixa aparece em mais de uma tela, empurra o conteúdo e nada é buscado", async ({ page }) => {
  publicar([AVISO, OPORTUNIDADE]);
  await instalacaoNova(page);
  const escritas = vigiarEscritas(page);

  for (const caminho of ["/app/inbox", "/app/settings"]) {
    await page.goto(caminho);
    await expect(faixa(page), `${caminho}: a faixa de estreia não apareceu`).toContainText("Novo nesta versão: recados.");
    // EMPURRA, não cobre: o cabeçalho começa exatamente onde a pilha de faixas termina.
    await expect
      .poll(async () => {
        const topo = await medirTopo(page);
        return topo.fimDasFaixas > 0 && topo.cabecalho === topo.fimDasFaixas;
      }, { message: `${caminho}: o cabeçalho não começa onde a faixa termina` })
      .toBe(true);
    await expect(icone(page)).toBeVisible();
  }

  // "Ver como funciona" abre a apresentação — e continua sem buscar.
  await page.getByRole("button", { name: "Ver como funciona" }).click();
  await expect(gaveta(page).getByRole("heading", { name: "O que são os recados" })).toBeVisible();
  await expect(gaveta(page).getByText("Nada foi buscado ainda.")).toBeVisible();

  // O registro do que a tela mostrou: é dele que saem as 24 h da estreia.
  await afirmarEscritas(escritas, ["POST /estreia:aviso_exibido", "POST /estreia:apresentacao_aberta"]);
  expect(pedidos, "a estreia buscou o arquivo antes de alguém pedir para ver").toHaveLength(0);
});

test("estreia: Desligar tira o ícone, Desfazer devolve, o X fecha, e nada disso busca", async ({ page }) => {
  publicar([AVISO, OPORTUNIDADE]);
  await instalacaoNova(page);
  const escritas = vigiarEscritas(page);
  await page.goto("/app/inbox");
  await expect(faixa(page)).toContainText("Novo nesta versão: recados.");

  await page.getByRole("button", { name: "Desligar", exact: true }).click();
  await expect(faixa(page)).toContainText("Recados desligados. Seu sistema não chegou a buscar nada.");
  await expect(icone(page), "com tudo desligado o ícone tem de sair do cabeçalho").toHaveCount(0);
  // O ícone sai antes de o servidor responder: quem prova o desligamento é a linha gravada.
  await afirmarEscritas(escritas, ["PATCH /preferencias"]);
  await expect
    .poll(async () => (await db().from("platform_config").select("valor").eq("chave", "RECADOS_GERAL").maybeSingle()).data?.valor)
    .toBe("desligado");

  await page.getByRole("button", { name: "Desfazer" }).click();
  await expect(faixa(page)).toContainText("Novo nesta versão: recados.");
  await expect(icone(page)).toBeVisible();
  await expect
    .poll(async () => (await db().from("platform_config").select("valor").eq("chave", "RECADOS_GERAL").maybeSingle()).data?.valor)
    .toBe("ligado");

  await fecharAFaixa(page, "estreia");
  await expect(faixa(page)).toHaveCount(0);
  await expect(icone(page), "o X fecha a estreia, não o canal").toBeVisible();
  // Sem faixa, o cabeçalho volta ao topo da tela.
  await expect.poll(async () => (await medirTopo(page)).cabecalho).toBe(0);

  await page.reload();
  await expect(icone(page)).toBeVisible();
  await expect(faixa(page), "a estreia fechada voltou ao recarregar").toHaveCount(0);

  await afirmarEscritas(escritas, ["POST /estreia:estreia_fechada"]);
  expect(pedidos).toHaveLength(0);
});

test("pedir para ver dispara UMA busca, sem dado da instalação, e a lista mostra o que passou", async ({ page }) => {
  publicar([AVISO, OPORTUNIDADE, OPORTUNIDADE_COM_LINK]);
  await instalacaoNova(page);
  const escritas = vigiarEscritas(page);
  await page.goto("/app/inbox");

  await icone(page).click();
  await gaveta(page).getByRole("button", { name: "Ver os recados" }).click();

  const itens = gaveta(page).locator("ul > li");
  await expect(itens).toHaveCount(2);
  await expect(itens.filter({ hasText: AVISO.titulo })).toHaveCount(1);
  await expect(itens.filter({ hasText: OPORTUNIDADE.titulo })).toHaveCount(1);
  await expect(gaveta(page).getByText(OPORTUNIDADE_COM_LINK.titulo), "oportunidade com link foi mostrada").toHaveCount(0);

  expect(pedidos, "pedir para ver tem de disparar exatamente uma busca").toHaveLength(1);
  const [pedido] = pedidos;
  expect(pedido!.metodo).toBe("GET");
  expect(pedido!.url, "o pedido levou algo além do caminho do arquivo").toBe(new URL(ORIGEM).pathname);
  const nomes = Object.keys(pedido!.cabecalhos);
  for (const proibido of ["cookie", "authorization", "referer", "origin", "x-forwarded-for", "x-request-id", "sentry-trace", "baggage", "traceparent"]) {
    expect(nomes, `o pedido levou o cabeçalho ${proibido}`).not.toContain(proibido);
  }

  // O resultado fica na memória do servidor: navegar não busca de novo.
  await page.goto("/app/settings");
  await page.goto("/app/inbox");
  await expect(icone(page)).toBeVisible();
  expect(pedidos).toHaveLength(1);
  // Pedir para ver é escolha de quem administra; ver a lista grava os recados como vistos.
  await afirmarEscritas(escritas, ["POST /estreia:pediu_para_ver", "PATCH /marcas"]);
});

test("faixa de aviso: empurra o conteúdo, o X fecha de vez e o ponto do ícone fica até a lista ser aberta", async ({ page }) => {
  publicar([AVISO]);
  await instalacaoNova(page);
  await estreiaJaPassou();
  const escritas = vigiarEscritas(page);
  await page.goto("/app/inbox");

  // Aviso comum ESPERA outra faixa do produto sair (conexão caída, saldo da IA…).
  // Com uma delas no topo esta medida não é a do aviso.
  expect(
    (await medirTopo(page)).outrasFaixas,
    "precondição: há outra faixa do produto no topo, e a de aviso espera ela sair",
  ).toBe(0);

  await expect(faixa(page)).toContainText(`Aviso sobre o sistema. ${AVISO.titulo}`);
  await expect(faixa(page)).toHaveAttribute("role", "status");
  await expect
    .poll(async () => {
      const topo = await medirTopo(page);
      return topo.fimDasFaixas > 0 && topo.cabecalho === topo.fimDasFaixas;
    }, { message: "o cabeçalho não começa onde a faixa de aviso termina" })
    .toBe(true);
  await expect(icone(page).locator("[data-ponto]")).toHaveAttribute("data-ponto", "cheio");

  await fecharAFaixa(page, "faixa");
  await expect(faixa(page)).toHaveCount(0);

  await page.reload();
  await expect(icone(page).locator("[data-ponto]"), "fechar a faixa não é ler o recado").toHaveAttribute("data-ponto", "cheio");
  await expect(faixa(page), "a faixa fechada voltou ao recarregar").toHaveCount(0);

  await icone(page).click();
  await expect(gaveta(page).locator("ul > li")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(gaveta(page)).toHaveCount(0);
  await expect(icone(page).locator("[data-ponto]"), "aberta a lista, o ponto tem de sair").toHaveCount(0);

  await afirmarEscritas(escritas, ["POST /faixa:exibida", "POST /faixa:encerrada", "PATCH /marcas"]);
  expect(pedidos).toHaveLength(1);
});

test("Configurações › Recados: Desligar tudo persiste, tira o ícone e o sistema para de buscar", async ({ page }) => {
  publicar([AVISO, OPORTUNIDADE]);
  await instalacaoNova(page);
  await estreiaJaPassou();
  const escritas = vigiarEscritas(page);
  await page.goto(TELA);

  const chaves = page.getByRole("switch");
  await expect(chaves).toHaveCount(2);
  await expect(chaves.nth(0)).toBeChecked();
  await expect(chaves.nth(1)).toBeChecked();
  await expect(page.getByText("Deu certo.")).toBeVisible();
  expect(pedidos).toHaveLength(1);

  await page.getByRole("button", { name: "Desligar tudo" }).click();
  await expect(chaves.nth(0)).not.toBeChecked();
  await expect(chaves.nth(1)).not.toBeChecked();
  await expect(icone(page)).toHaveCount(0);
  await afirmarEscritas(escritas, ["PATCH /preferencias"]);

  await page.reload();
  await expect(chaves.nth(0), "o desligamento não persistiu").not.toBeChecked();
  await expect(chaves.nth(1), "o desligamento não persistiu").not.toBeChecked();

  for (const caminho of ["/app/inbox", "/app/settings"]) {
    await page.goto(caminho);
    await expect(page.getByTestId("alerts-bell")).toBeVisible();
    await expect(icone(page), `${caminho}: o ícone voltou com tudo desligado`).toHaveCount(0);
    await expect(faixa(page)).toHaveCount(0);
  }
  // A porta de volta continua no hub de Configurações.
  await expect(page.locator(`a[href="${TELA}"]`)).toContainText("Desligado");

  expect(pedidos, "com tudo desligado o sistema continuou buscando o arquivo").toHaveLength(1);
});

test("arquivo adulterado: nada dele aparece e a gaveta diz que foi recusado", async ({ page }) => {
  publicarAdulterado([AVISO, OPORTUNIDADE]);
  await instalacaoNova(page);
  await estreiaJaPassou();
  await page.goto("/app/inbox");

  await expect(icone(page).locator("[data-ponto]")).toHaveAttribute("data-ponto", "erro");
  expect(pedidos, "o arquivo adulterado nem chegou a ser pedido: o caso não mediu a recusa").toHaveLength(1);
  await expect(faixa(page)).toHaveCount(0);
  await expect(page.getByText(/orreção importante/)).toHaveCount(0);

  await icone(page).click();
  await expect(
    gaveta(page).getByText("Um arquivo de recados foi recusado porque não pôde ser confirmado."),
  ).toBeVisible();
  await expect(gaveta(page).locator("ul > li")).toHaveCount(0);
  await expect(gaveta(page).getByText(OPORTUNIDADE.titulo)).toHaveCount(0);
});

/** O que quem NÃO administra a instalação encontra: nada, e a recusa nas duas portas. */
async function afirmarQueNaoVe(page: Page, quem: string): Promise<void> {
  const pedidosDoNavegador: string[] = [];
  page.on("request", (pedido) => {
    if (pedido.url().includes(API)) pedidosDoNavegador.push(pedido.url());
  });

  for (const caminho of ["/app/inbox", "/app/settings"]) {
    await page.goto(caminho);
    // Controle positivo: a casca montou. Sem isto, "não há ícone" passaria numa tela em branco.
    await expect(page.getByTestId("alerts-bell"), `${quem}, ${caminho}: o cabeçalho não montou`).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(icone(page), `${quem}, ${caminho}: vê o ícone de recados`).toHaveCount(0);
    await expect(page.locator("[data-faixa-de-recado]"), `${quem}, ${caminho}: vê a faixa`).toHaveCount(0);
  }
  await expect(page.locator(`a[href="${TELA}"]`), `${quem}: o hub oferece o cartão Recados`).toHaveCount(0);

  // O que a pessoa vê, e não o código HTTP: `/app` responde em fluxo, e o 200 sai antes do `notFound()`.
  await page.goto(TELA);
  await expect(page.getByRole("heading", { name: /^404/ }), `${quem}: ${TELA} não é a página de não encontrada`).toBeVisible();
  const resposta = await page.request.get(API);
  expect(resposta.status(), `${quem}: GET ${API}`).toBe(403);
  expect(((await resposta.json()) as { error?: { code?: string } }).error?.code).toBe("forbidden");

  expect(pedidosDoNavegador, `${quem}: o navegador pediu a API de recados`).toEqual([]);
}

test("quem não administra a instalação (atendente e admin da organização) não vê nada: página de não encontrada e 403 na API", async ({ browser, page }, testInfo) => {
  test.setTimeout(150_000);
  publicar([AVISO]);
  await instalacaoNova(page);
  await estreiaJaPassou();
  // Controle positivo: para o dono, AGORA, há faixa. Sem isto o "não vê" abaixo
  // passaria com o canal quieto para todo mundo.
  await page.goto("/app/inbox");
  await expect(faixa(page)).toContainText("Aviso sobre o sistema.");
  const antes = pedidos.length;

  const creds = lerCreds();
  // O admin da organização é o papel mais alto DENTRO do tenant: se alguém
  // vazasse, seria ele. E ele só mede isso se não tiver sido promovido a dono.
  await afirmarAdminDeTenantPuro(creds.users.admin!.email);

  const novoContexto = async () => {
    const contexto = await browser.newContext({ baseURL: testInfo.project.use.baseURL, storageState: undefined });
    contexto.on("page", esperarARevelacaoNasCargas);
    return contexto;
  };

  const doAtendente = await novoContexto();
  try {
    const tela = await doAtendente.newPage();
    await tela.goto("/login");
    await tela.locator("#email").fill(creds.users.agent!.email);
    await tela.locator("#password").fill(creds.password);
    await tela.getByRole("button", { name: "Entrar", exact: true }).click();
    await tela.waitForURL(/\/app\//, { timeout: 30_000 });
    await afirmarQueNaoVe(tela, "atendente");
  } finally {
    await doAtendente.close();
  }

  const doAdmin = await novoContexto();
  try {
    const tela = await doAdmin.newPage();
    await loginComoAdmin(tela, creds);
    await afirmarQueNaoVe(tela, "admin da organização");
  } finally {
    await doAdmin.close();
  }

  expect(pedidos, "a visita de quem não administra fez o servidor buscar o arquivo").toHaveLength(antes);
});
