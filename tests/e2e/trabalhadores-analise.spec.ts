/**
 * Jornada 2: a mesma pergunta respondida por amostra, com leitura completa e, depois, só com o que
 * chegou de novo. A tela diz quanto foi lido, mostra o número do sistema e leva à conversa que prova.
 */
import {
  abrirCanal,
  abrirCenario,
  abrirConversa,
  analisar,
  contratar,
  entrar,
  fecharCenario,
  fotografar,
  lerLinhas,
  pedirPelaTela,
  trabalhar,
  type Cenario,
} from "./helpers/trabalhadores";
import { expect, test, type Page } from "./helpers/test";

test.describe.configure({ mode: "serial", timeout: 300_000 });

const PERGUNTA = "Dá para parcelar em quantas vezes?";
const TOTAL = 64;
/** `LIMITES.amostraRapida`: a leitura rápida abre no máximo este tanto. */
const AMOSTRA = 60;

let c: Cenario;
let canal: string;
test.beforeAll(async () => {
  c = await abrirCenario("Loja Horizonte");
  await contratar(c, "Analista da loja", ["analista"]);
  canal = await abrirCanal(c);
  const nomes = Array.from({ length: TOTAL }, (_, i) => `Cliente fictício ${i + 1}`);
  // Uma em cada quatro fica sem resposta, para a amostra sempre encontrar o que citar.
  for (const [i, nome] of nomes.entries()) {
    await abrirConversa(c, canal, nome, [
      { de: "cliente", texto: PERGUNTA, ha: 300 + i },
      ...(i % 4 === 0 ? [] : [{ de: "ia" as const, texto: "Em até seis vezes, sem juros.", ha: 299 + i }]),
    ]);
  }
});
test.afterAll(() => fecharCenario(c));

/** Pede pela tela, deixa o executor trabalhar e abre a análise pela entrega. Devolve quantas ele leu. */
async function pedirEAbrir(page: Page, leitura: "rapida" | "completa" | "continua", trecho: string): Promise<number> {
  const tarefa = await pedirPelaTela(page, { pedido: "O que a IA não está sabendo responder?", leitura });
  let lidas = 0;
  await trabalhar(async (e) => {
    lidas = (await analisar(e, `Leitura ${leitura}`, trecho)).length;
  });
  const [entrega] = await lerLinhas("trabalhadores_entregas", c.org, "ref_id", { tarefa_id: tarefa, tipo: "analise" });
  await page.reload();
  await page.getByRole("main").locator(`a[href="/app/trabalhadores/analises/${entrega!.ref_id}"]`).click();
  await expect(page.getByRole("heading", { level: 1, name: `Leitura ${leitura}` })).toBeVisible();
  return lidas;
}

test("por amostra: a tela diz o que ficou de fora", async ({ page }) => {
  await entrar(page, c);
  expect(await pedirEAbrir(page, "rapida", PERGUNTA)).toBe(AMOSTRA);
  const tela = page.getByRole("main");
  await expect(tela.getByText(`${AMOSTRA} de ${TOTAL} conversas do período foram lidas inteiras.`)).toBeVisible();
  await expect(tela.getByText(`${TOTAL - AMOSTRA} ficaram fora da amostra escolhida.`)).toBeVisible();
  await expect(tela.getByText("O que está abaixo vale para o que foi lido, não para todas as conversas.")).toBeVisible();
  await fotografar(page, "2-amostra");
});

test("completa: tudo lido, número do sistema e prova que abre a conversa", async ({ page }) => {
  await entrar(page, c);
  expect(await pedirEAbrir(page, "completa", PERGUNTA)).toBe(TOTAL);
  const tela = page.getByRole("main");
  await expect(tela.getByText(`${TOTAL} de ${TOTAL} conversas do período foram lidas inteiras.`)).toBeVisible();
  // O número do resumo é escrito pelo servidor, a partir do que ele mesmo contou.
  await expect(tela.getByText(`Clientes escreveram em ${TOTAL} conversas.`, { exact: false })).toBeVisible();
  await expect(tela.getByText("Números do período")).toBeVisible();
  await tela.getByText("Ver as provas (1)").click();
  await expect(tela.getByText(PERGUNTA).first()).toBeVisible();
  await fotografar(page, "2-completa");
  await tela.getByRole("link", { name: "Abrir a conversa" }).click();
  await page.waitForURL(/\/app\/inbox\/[0-9a-f-]{36}/);
  await expect(page.getByText(PERGUNTA).first()).toBeVisible();
});

test("contínua: só a conversa que chegou depois", async ({ page }) => {
  // O corte da leitura fica alguns minutos atrás do relógio, para não pegar conversa no meio.
  await abrirConversa(c, canal, "Cliente fictício novo", [{ de: "cliente", texto: "Vocês entregam no sábado?", ha: 5 }]);
  await entrar(page, c);
  expect(await pedirEAbrir(page, "continua", "entregam no sábado")).toBe(1);
  await expect(page.getByRole("main").getByText("1 de 1 conversas com novidade foram lidas inteiras.")).toBeVisible();
  await fotografar(page, "2-continua");
  const original = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  const tela = page.getByRole("main");
  const semSobra = async () =>
    expect(await page.evaluate(() => Math.max(...[document.documentElement, document.querySelector("main")!].map((p) => p.scrollWidth - p.clientWidth)))).toBeLessThanOrEqual(0);
  // Sem rotina, monitorar não promete o que não vai acontecer.
  await tela.getByRole("button", { name: "Monitorar" }).click();
  await expect(tela.getByText("Monitorando", { exact: true })).toBeVisible();
  await expect(tela.getByText("Nada vai vigiar isto até alguém pedir outra análise", { exact: false })).toBeVisible();
  await semSobra();
  await fotografar(page, "2-celular-monitorando");

  // A análise seguinte não o viu: a tela diz em quantas conversas com novidade se procurou, e não quantas releu.
  // O corte fica três minutos atrás: a mensagem precisa ser mais velha que isso, e mais nova que o corte da análise anterior.
  await abrirConversa(c, canal, "Cliente fictício satisfeito", [{ de: "cliente", texto: "Obrigado pela ajuda!", ha: 3.02 }]);
  await pedirEAbrir(page, "completa", "frase que ninguém disse");
  await page.goto(original);
  await expect(tela.getByText(/^Não apareceu na única conversa com mensagem nova lida na análise de .+ Isso não quer dizer que acabou\./)).toBeVisible();
  await expect(tela.getByText("Monitorando", { exact: true })).toBeVisible();
  await semSobra();
  await fotografar(page, "2-celular-nao-apareceu");

  // A outra o viu: o achado volta a pedir atenção, e cada análise leva à outra.
  await abrirConversa(c, canal, "Cliente fictício de volta", [{ de: "cliente", texto: "Vocês entregam no domingo?", ha: 3.02 }]);
  await pedirEAbrir(page, "completa", "entregam no domingo");
  await expect(tela.getByText("Alguém pediu para monitorar isto em outra análise", { exact: false })).toBeVisible();
  await semSobra();
  await fotografar(page, "2-celular-analise-que-viu");
  await tela.getByRole("link", { name: "Ver a análise anterior" }).click();
  await page.waitForURL(original);
  await expect(tela.getByText("Apareceu de novo", { exact: true })).toBeVisible();
  await expect(tela.getByText("Monitorando", { exact: true })).toHaveCount(0);
  await semSobra();
  await fotografar(page, "2-celular-apareceu-de-novo");

  // Só uma pessoa encerra o achado, e a tela continua dizendo isso depois de recarregar, inclusive no celular.
  await tela.getByRole("button", { name: "Marcar como resolvido" }).click();
  await expect(tela.getByText("Resolvido", { exact: true })).toBeVisible();
  await page.reload();
  await expect(tela.getByText("Resolvido", { exact: true })).toBeVisible();
  await expect(tela.getByRole("button", { name: "Marcar como resolvido" })).toHaveCount(0);
  expect(await lerLinhas("trabalhadores_achados", c.org, "situacao", { situacao: "resolvido" })).toHaveLength(1);
  await semSobra();
  await fotografar(page, "2-celular-resolvido");
});
