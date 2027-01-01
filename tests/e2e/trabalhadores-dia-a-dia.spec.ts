/**
 * Jornada 5: o uso de todo dia. Rotina que roda e que é pulada, quadro de tarefas, a equipe, a tarefa ao
 * vivo com a rede caindo, o que cada papel vê, o celular de 390 px e um caminho inteiro só com o teclado.
 */
import { readFile } from "node:fs/promises";

import {
  abrirCanal,
  abrirCenario,
  abrirConversa,
  abrirPessoa,
  analisar,
  banco,
  baterRelogio,
  contratar,
  cumprir,
  darSinalDeVida,
  doExecutor,
  entrar,
  fecharCenario,
  fotografar,
  lerLinhas,
  pedirPelaTela,
  reivindicar,
  trabalhar,
  type Cenario,
} from "./helpers/trabalhadores";
import { esperarARevelacaoNasCargas, expect, test, type Locator, type Page } from "./helpers/test";

test.describe.configure({ mode: "serial", timeout: 180_000 });

const ROTINA = "Revisão da manhã";
const PERGUNTA = "Vocês atendem no sábado?";

let c: Cenario;
test.beforeAll(async () => {
  c = await abrirCenario("Barbearia Nova Era");
  const canal = await abrirCanal(c);
  await abrirConversa(c, canal, "Cliente fictício", [{ de: "cliente", texto: PERGUNTA, ha: 60 }]);
  await contratar(c, "Analista da barbearia", ["analista"]);
  await darSinalDeVida();
});
test.afterAll(() => fecharCenario(c));
test.beforeEach(({ page }) => entrar(page, c));

const tarefas = (filtro: Record<string, unknown> = {}) => lerLinhas("trabalhadores_tarefas", c.org, "id, titulo, situacao", filtro);

test("rotina: prévia, simulação, uma vez que roda e uma que é pulada", async ({ page }) => {
  const tela = page.getByRole("main");
  await page.goto("/app/trabalhadores/rotinas");
  await tela.getByRole("button", { name: "Criar a primeira rotina" }).click();
  const janela = page.getByRole("dialog", { name: "Nova rotina" });
  await janela.getByLabel("Nome da rotina").fill(ROTINA);
  await janela.getByLabel("O que a equipe deve fazer?").fill("Leia as conversas de ontem e diga o que ficou sem resposta.");
  await janela.getByLabel("Frequência").selectOption({ label: "Todos os dias" });
  await janela.getByLabel("Horário", { exact: true }).fill("07:45");
  const proximas = janela.getByRole("listitem").filter({ hasText: "07:45" });
  await expect(proximas).toHaveCount(5);
  await fotografar(page, "5-rotina-nova");
  await janela.getByRole("button", { name: "Salvar rotina" }).click();
  await expect(page.getByText("Rotina criada.")).toBeVisible();
  await expect(tela.getByText("Todos os dias, às 07:45", { exact: false })).toBeVisible();

  await tela.getByRole("button", { name: "Simular agora" }).click();
  await expect(tela.getByText("Foi só uma simulação: nada foi criado.")).toBeVisible();
  expect(await tarefas()).toHaveLength(0);

  // Em vez de esperar até amanhã, a próxima vez dela é trazida para agora. Quem roda é o relógio do servidor.
  const chegarAHora = async (haMinutos: number) => {
    const { error } = await banco
      .from("trabalhadores_rotinas")
      .update({ proxima_em: new Date(Date.now() - haMinutos * 60_000).toISOString() })
      .eq("organization_id", c.org);
    if (error) throw error;
    await baterRelogio();
  };
  await chegarAHora(2);
  expect(await tarefas({ titulo: ROTINA })).toHaveLength(1);
  // A de antes ainda está aberta: a rotina não empilha outra.
  await chegarAHora(1);
  expect(await tarefas({ titulo: ROTINA })).toHaveLength(1);

  await page.reload();
  await expect(tela.getByText("Da última vez, foi pulada:", { exact: false })).toBeVisible();
  await tela.getByText("Histórico").click();
  await expect(tela.getByText("Pulou", { exact: true })).toBeVisible();
  await expect(tela.getByText("Criou uma tarefa", { exact: true })).toBeVisible();
  await fotografar(page, "5-rotina-historico");
  await tela.getByRole("link", { name: "Ver a tarefa" }).click();
  await expect(tela.getByRole("heading", { name: ROTINA })).toBeVisible();

  await page.goto("/app/trabalhadores/rotinas");
  await tela.getByRole("switch", { name: `Rotina ${ROTINA} ligada` }).click();
  await expect(tela.getByText("Pausada", { exact: true })).toBeVisible();
});

test("quadro: busca, filtros, pausar, retomar e cancelar", async ({ page }) => {
  const tela = page.getByRole("main");
  await pedirPelaTela(page, { pedido: "Conferir os horários de sábado" });
  await page.goto("/app/trabalhadores/tarefas");
  await tela.getByRole("navigation", { name: "Forma de ver" }).getByRole("link", { name: "Quadro" }).click();
  await expect(page).toHaveURL(/ver=quadro/);
  const quadro = tela.getByRole("group", { name: "Quadro de tarefas" });
  const coluna = (nome: string) => quadro.getByRole("region", { name: nome });
  const cartao = (nome: string) => coluna(nome).getByRole("link", { name: "Conferir os horários de sábado" });
  await expect(cartao("Na fila")).toBeVisible();
  await expect(coluna("Na fila").getByRole("listitem")).toHaveCount(2);
  await fotografar(page, "5-quadro");

  await tela.getByRole("searchbox", { name: "Buscar tarefa pelo título" }).fill("sábado");
  await tela.getByRole("button", { name: "Buscar", exact: true }).click();
  await expect(coluna("Na fila").getByRole("listitem")).toHaveCount(1);

  const comando = async (nome: string) => {
    await tela.getByRole("button", { name: "Comandos de Conferir os horários de sábado" }).click();
    await page.getByRole("menuitem", { name: nome, exact: true }).click();
  };
  await comando("Pausar");
  await expect(cartao("Paradas")).toBeVisible();
  await comando("Retomar");
  await expect(cartao("Na fila")).toBeVisible();
  await comando("Cancelar tarefa");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar tarefa" }).click();
  await expect(cartao("Encerradas")).toBeVisible();
  expect((await tarefas({ titulo: "Conferir os horários de sábado" }))[0]!.situacao).toBe("cancelada");

  await tela.getByRole("navigation", { name: "Filtrar tarefas" }).getByRole("link", { name: "Em execução" }).click();
  await expect(tela.getByText("Nenhuma tarefa aqui")).toBeVisible();
});

test("equipe: editar, copiar, exportar e importar", async ({ page }) => {
  const tela = page.getByRole("main");
  await page.goto("/app/trabalhadores/equipe");
  await tela.getByRole("button", { name: "Editar", exact: true }).click();
  const janela = page.getByRole("dialog", { name: "Editar trabalhador" });
  await janela.getByLabel("Missão").fill("Achar o que os clientes perguntam e ninguém responde.");
  await janela.getByRole("button", { name: "Salvar trabalhador" }).click();
  await expect(page.getByText("Trabalhador salvo.")).toBeVisible();
  await expect(tela.getByText("Achar o que os clientes perguntam e ninguém responde.")).toBeVisible();

  const baixado = page.waitForEvent("download");
  await tela.getByRole("button", { name: "Exportar", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Exportar mesmo assim" }).click();
  const conteudo = await readFile((await (await baixado).path())!, "utf8");
  // O arquivo serve para outra empresa: nada desta vai nele.
  expect(conteudo).not.toContain(c.org);

  await tela.getByRole("button", { name: "Criar uma cópia" }).click();
  await expect(page.getByText("Cópia criada.")).toBeVisible();
  await expect.poll(async () => (await lerLinhas("trabalhadores_equipe", c.org, "id")).length).toBe(2);

  const importado = JSON.parse(conteudo);
  importado.trabalhador.nome = "Analista importado";
  await tela.getByLabel("Arquivo do trabalhador").setInputFiles({
    name: "trabalhador.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(importado)),
  });
  await expect(tela.getByRole("heading", { name: "Analista importado" })).toBeVisible();
  // Chega parado: quem o liga é a pessoa, depois de escolher a conta.
  await expect(tela.getByRole("switch", { name: "Analista importado pode trabalhar" })).not.toBeChecked();
  await fotografar(page, "5-equipe");
});

test("a tarefa aberta acompanha o trabalho, e se recupera quando a rede volta", async ({ page, context }) => {
  // A da rotina chegou primeiro, e a fila respeita a ordem.
  await trabalhar(async (e) => void (await analisar(e, "Revisão feita", PERGUNTA)));
  const tela = page.getByRole("main");
  await pedirPelaTela(page, { pedido: "O que ficou sem resposta?", leitura: "completa" });
  await expect(tela.getByText("Na fila", { exact: true })).toBeVisible();
  await darSinalDeVida();
  let trabalho: Awaited<ReturnType<typeof reivindicar>> = null;
  await expect.poll(async () => (trabalho = await reivindicar()) !== null, { timeout: 30_000 }).toBe(true);
  await expect(tela.getByText("Em execução", { exact: true })).toBeVisible({ timeout: 30_000 });
  await fotografar(page, "5-ao-vivo");

  await context.setOffline(true);
  await cumprir(trabalho!, async (e) => void (await analisar(e, "Sábado sem resposta", PERGUNTA)));
  // Sem rede a tela segura o que já tinha.
  await expect(tela.getByRole("heading", { name: "O que ficou sem resposta?" })).toBeVisible();
  await expect(tela.getByText("Concluída", { exact: true })).toHaveCount(0);
  await fotografar(page, "5-sem-rede");
  await context.setOffline(false);
  await expect(tela.getByText("Concluída", { exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(tela.getByRole("heading", { name: "Entregas" })).toBeVisible();
  await expect(tela.getByText("Sábado sem resposta", { exact: true })).toBeVisible();
  await fotografar(page, "5-rede-voltou");
});

test("a tarefa que falha diz a causa, o próximo passo e o código para o suporte", async ({ page }) => {
  const tela = page.getByRole("main");
  await pedirPelaTela(page, { pedido: "Resumir as conversas da semana" });
  await darSinalDeVida();
  let trabalho: Awaited<ReturnType<typeof reivindicar>> = null;
  await expect.poll(async () => (trabalho = await reivindicar()) !== null, { timeout: 30_000 }).toBe(true);
  const { execucao_id, posse_id } = trabalho!;
  await doExecutor("encerrar", { execucao_id, posse_id, motivo: "erro_do_programa", causa: "fechou_sozinho", numero: 137 });
  const aviso = tela.getByRole("alert").filter({ hasText: "A tarefa não foi concluída." });
  await expect(aviso).toContainText("O programa de IA fechou sozinho antes de terminar.", { timeout: 30_000 });
  await expect(aviso).toContainText("Toque em “Tentar de novo”.");
  await expect(aviso).toContainText("Código para o suporte: fechou_sozinho-137");
  await expect(tela.getByRole("button", { name: "Tentar de novo" })).toBeVisible();
  await fotografar(page, "5-falha");
});

test("gerente e atendente veem só o que podem", async ({ browser }) => {
  const comPapel = async (papel: "manager" | "agent", nome: string) => {
    const sessao = await browser.newContext({ locale: "pt-BR" });
    sessao.on("page", esperarARevelacaoNasCargas);
    const page = await sessao.newPage();
    await entrar(page, await abrirPessoa(c, papel, nome));
    return page;
  };
  const gerente = await comPapel("manager", "Rui Gerente");
  await gerente.goto("/app/trabalhadores/tarefas");
  await expect(gerente.getByRole("main").getByRole("link", { name: "O que ficou sem resposta?" })).toBeVisible();
  await fotografar(gerente, "5-gerente");
  await gerente.goto("/app/settings/trabalhadores");
  await expect(gerente).toHaveURL(/\/403/);
  await gerente.context().close();

  const atendente = await comPapel("agent", "Bia Atendente");
  await atendente.goto("/app/trabalhadores");
  await expect(atendente).toHaveURL(/\/403/);
  expect((await atendente.request.get("/api/v1/trabalhadores/tarefas")).status()).toBe(403);
  await fotografar(atendente, "5-atendente");
  await atendente.context().close();
});

test("no celular de 390 px nenhuma tela rola para o lado", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const [tarefa] = await tarefas({ titulo: "O que ficou sem resposta?" });
  const [falha] = await tarefas({ situacao: "falhou" });
  const sobras: Record<string, number> = {};
  for (const parte of ["", "/nova", "/tarefas", "/tarefas?ver=quadro", `/tarefas/${tarefa!.id}`, `/tarefas/${falha!.id}`, "/aprovacoes", "/equipe", "/rotinas", "/resultados"]) {
    const rota = `/app/trabalhadores${parte}`;
    expect((await page.goto(rota))!.status(), rota).toBe(200);
    await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
    await expect(page.getByRole("status", { name: "Carregando." })).toHaveCount(0);
    if (parte.endsWith(falha!.id as string)) await expect(page.getByText("Código para o suporte: fechou_sozinho-137")).toBeVisible();
    sobras[rota] = await page.evaluate(() => {
      const partes = [document.documentElement, document.querySelector("main")!];
      return Math.max(...partes.map((p) => p.scrollWidth - p.clientWidth));
    });
    await fotografar(page, `5-celular${parte.replace(tarefa!.id as string, "detalhe").replace(falha!.id as string, "falha").replace(/\W+/g, "-")}`);
  }
  expect(Object.entries(sobras).filter(([, px]) => px > 0)).toEqual([]);
});

/** Anda com Tab até o elemento receber o foco, como quem não usa mouse. */
async function andarAte(page: Page, alvo: Locator): Promise<void> {
  await expect(alvo).toBeVisible();
  for (let passo = 0; passo < 80; passo += 1) {
    if (await alvo.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`O teclado não alcançou ${alvo}`);
}

test("criar e cancelar uma tarefa só com o teclado", async ({ page }) => {
  const tela = page.getByRole("main");
  await page.goto("/app/trabalhadores/tarefas");
  await andarAte(page, tela.getByRole("link", { name: "Nova tarefa" }));
  await page.keyboard.press("Enter");
  await andarAte(page, tela.getByLabel("O que você quer que a equipe faça?"));
  await page.keyboard.type("Pedido feito pelo teclado");
  await andarAte(page, tela.getByRole("button", { name: "Criar tarefa" }));
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/tarefas\/[0-9a-f-]{36}$/);
  await andarAte(page, tela.getByRole("button", { name: "Cancelar tarefa" }));
  await page.keyboard.press("Enter");
  const janela = page.getByRole("alertdialog");
  await andarAte(page, janela.getByRole("button", { name: "Cancelar tarefa" }));
  await page.keyboard.press("Enter");
  await expect(janela).toHaveCount(0);
  await expect(tela.getByText("Cancelada", { exact: true })).toBeVisible();
  expect((await tarefas({ titulo: "Pedido feito pelo teclado" }))[0]!.situacao).toBe("cancelada");
});
