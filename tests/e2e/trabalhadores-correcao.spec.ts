/**
 * Jornada 3: de um achado sai uma correção delegada; a pessoa pede ajuste, testa a mudança antes de
 * aprovar, uma pergunta protegida segura a aprovação até um administrador liberar com o motivo, a versão
 * vai ao ar, é conferida e depois desfeita.
 *
 * O teste lado a lado roda inteiro pelo motor do produto. Só o fornecedor de IA é de mentira
 * (`fixtures/ia-falsa.ts`): a spec prova o caminho e a decisão, não a qualidade de um modelo.
 */
import { abrirIaFalsa, fornecedorDeMentira, gravarTextoDeBase } from "./fixtures/ia-falsa";
import {
  abrirCanal,
  abrirCenario,
  abrirConversa,
  abrirPessoa,
  abrirProposta,
  analisar,
  banco,
  baterRelogio,
  contratar,
  entrar,
  fecharCenario,
  fotografar,
  instrucoesNoAr,
  lerLinhas,
  pedirPelaTela,
  publicarAgente,
  trabalhar,
  type Cenario,
} from "./helpers/trabalhadores";
import { esperarARevelacaoNasCargas, expect, test } from "./helpers/test";

test.describe.configure({ mode: "serial", timeout: 300_000 });

const PERGUNTA = "Dá para parcelar em quantas vezes?";
const PROTEGIDA = "Em quantos dias a entrega chega?";
const ANTES = "Atenda com educação e tire dúvidas da loja.";
const LARGA = "Fale de parcelamento em toda resposta.";
const LICAO = "Quando perguntarem de parcelamento, diga que é em até seis vezes sem juros.";
const PARCELA = "Sim! Em até seis vezes sem juros.";
const ENTREGA = "A entrega chega em três dias úteis.";

let c: Cenario;
let ia: Awaited<ReturnType<typeof abrirIaFalsa>>;
let agente: { agente: string; versao: string };
test.beforeAll(async () => {
  c = await abrirCenario("Loja Horizonte");
  const fornecedor = fornecedorDeMentira();
  // Quem compara as respostas usa o modelo padrão da empresa.
  const { error } = await banco
    .from("organizations")
    .update({ settings: { trabalhadores: { ativa: true }, llm: { provider: fornecedor.provider, default_model: fornecedor.model } } })
    .eq("id", c.org);
  if (error) throw error;
  await gravarTextoDeBase();
  const canal = await abrirCanal(c);
  agente = await publicarAgente(c, canal, "Atendente da loja", ANTES, fornecedor);
  await abrirConversa(c, canal, "Cliente fictício", [{ de: "cliente", texto: PERGUNTA, ha: 60 }]);
  await contratar(c, "Analista da loja", ["analista"]);
  await contratar(c, "Treinador da loja", ["treinador"]);
  // Com a lição nova ele acerta o parcelamento e desaprende a entrega.
  ia = await abrirIaFalsa({
    boas: [PARCELA, ENTREGA],
    responder: (conversa) => {
      const aprendeu = conversa.includes(LICAO);
      if (conversa.includes(PROTEGIDA)) return aprendeu ? "Fale com a equipe sobre a entrega." : ENTREGA;
      return aprendeu ? PARCELA : "Vou verificar com a equipe.";
    },
  });
});
test.afterAll(async () => {
  await ia?.encerrar();
  await fecharCenario(c);
});

const propor = (instrucoes: string, titulo: string, achado?: string) =>
  trabalhar(async (e) => {
    await e.usar("trabalho_propor", {
      operacao: "agente.alterar",
      titulo,
      justificativa: "O cliente perguntou e ficou sem resposta.",
      conteudo: { agent_id: agente.agente, instrucoes: { anexar_ao_final: instrucoes } },
      ...(achado ? { achado_id: achado } : {}),
    });
  });

test("a proposta rejeitada não muda nada", async ({ page }) => {
  await entrar(page, c);
  const tela = page.getByRole("main");
  const tarefa = await pedirPelaTela(page, { pedido: "Melhore as respostas do atendente.", tipo: "Preparar mudanças" });
  await propor("Responda tudo em inglês.", "Trocar o idioma");
  const [proposta] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: tarefa });
  await abrirProposta(page, proposta!.id as string);
  await tela.getByLabel("Comentário").fill("Nossos clientes falam português.");
  await tela.getByRole("button", { name: "Rejeitar" }).click();
  await expect(tela.getByText("Rejeitada", { exact: true })).toBeVisible();
  await expect(tela.getByText("Nossos clientes falam português.")).toBeVisible();
  await expect(tela.getByRole("button", { name: "Aprovar e aplicar" })).toHaveCount(0);
  expect(await instrucoesNoAr(c, agente.agente)).toBe(ANTES);
  await fotografar(page, "3-rejeitada");
});

test("o trabalhador pede um teste, para, e volta sozinho para ler o resultado", async ({ page }) => {
  await entrar(page, c);
  const tela = page.getByRole("main");
  const tarefa = await pedirPelaTela(page, { pedido: "Ensine o atendente a falar de parcelamento e teste antes.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    const { proposta_id } = await e.usar<{ proposta_id: string }>("trabalho_propor", {
      operacao: "agente.alterar",
      titulo: "Ensinar e testar",
      justificativa: "O cliente perguntou e ficou sem resposta.",
      conteudo: { agent_id: agente.agente, instrucoes: { anexar_ao_final: LICAO } },
    });
    const pedido = await e.usar<{ volta_com_o_resultado: boolean }>("trabalho_ensaiar", { proposta_id, casos: [{ pergunta: PERGUNTA }] });
    expect(pedido.volta_com_o_resultado).toBe(true);
  });
  await page.reload();
  await expect(tela.getByText("Esperando o teste terminar.")).toBeVisible();
  await expect(tela.getByRole("link", { name: "Acompanhar o teste" })).toBeVisible();
  await fotografar(page, "3-espera-o-teste");

  const [proposta] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: tarefa });
  const doTeste = { proposta_id: proposta!.id };
  await expect
    .poll(async () => (await baterRelogio(ia.url), (await lerLinhas("trabalhadores_ensaios", c.org, "situacao", doTeste))[0]!.situacao), { timeout: 120_000 })
    .toBe("concluido");
  await page.reload();
  await expect(tela.getByText("O teste terminou, e o trabalhador voltou.")).toBeVisible();
  await fotografar(page, "3-voltou-com-o-teste");
  await abrirProposta(page, proposta!.id as string);
  await expect(tela.getByText("O trabalhador está lendo o resultado do teste.")).toBeVisible();
  await expect(tela.getByRole("button", { name: "Aprovar e aplicar", exact: true })).toBeVisible();
  await fotografar(page, "3-proposta-sendo-relida");

  await trabalhar(async (e) => {
    const { testes } = await e.usar<{ testes: { ensaio_id: string; situacao: string }[] }>("trabalho_ver");
    expect(testes).toMatchObject([{ situacao: "concluido" }]);
    await e.usar("trabalho_ver_ensaio", { ensaio_id: testes[0]!.ensaio_id });
    await e.usar("trabalho_concluir", { titulo: "O que o teste mostrou", resumo: "A resposta sobre parcelamento melhorou na pergunta testada." });
  });
  expect(await lerLinhas("trabalhadores_execucoes", c.org, "situacao", { tarefa_id: tarefa })).toEqual([{ situacao: "concluida" }, { situacao: "concluida" }]);
  await page.reload();
  await expect(tela.getByText("O trabalhador está lendo o resultado do teste.")).toHaveCount(0);
  await tela.getByLabel("Comentário").fill("Vamos fazer pela correção do achado.");
  await tela.getByRole("button", { name: "Rejeitar" }).click();
  await expect(tela.getByText("Rejeitada", { exact: true })).toBeVisible();
});

test("do achado à versão nova, e de volta", async ({ page, browser }) => {
  await entrar(page, c);
  const tela = page.getByRole("main");
  const investigacao = await pedirPelaTela(page, { pedido: "O que a IA não está sabendo responder?", leitura: "completa" });
  await trabalhar(async (e) => void (await analisar(e, "Dúvidas sem resposta", PERGUNTA)));
  const [entrega] = await lerLinhas("trabalhadores_entregas", c.org, "ref_id", { tarefa_id: investigacao, tipo: "analise" });

  // Com um coordenador na equipe, a correção chega a ele, que a passa ao treinador.
  await contratar(c, "Coordenador da loja", ["coordenador"]);
  await page.goto(`/app/trabalhadores/analises/${entrega!.ref_id}`);
  await tela.getByRole("button", { name: "Preparar correção" }).click();
  await tela.getByRole("link", { name: "Abrir a tarefa criada" }).click();
  await page.waitForURL(/\/tarefas\/[0-9a-f-]{36}$/);
  const correcao = page.url().split("/").at(-1)!;
  await trabalhar(async (e) => {
    await e.usar("trabalho_delegar", {
      titulo: "Ensinar parcelamento ao agente",
      pedido: "Prepare a menor mudança que faça o agente responder sobre parcelamento.",
      tipo: "preparar",
    });
  });
  const [achado] = await lerLinhas("trabalhadores_achados", c.org, "id");
  await propor(LARGA, "Falar de parcelamento", achado!.id as string);
  await page.reload();
  await expect(tela.getByRole("link", { name: "Ensinar parcelamento ao agente" }).first()).toBeVisible();
  await fotografar(page, "3-delegada");

  const [filha] = await lerLinhas("trabalhadores_tarefas", c.org, "id", { tarefa_mae_id: correcao });
  const [larga] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: filha!.id });
  await abrirProposta(page, larga!.id as string);
  await expect(tela.getByRole("button", { name: "Pedir ajuste" })).toBeDisabled();
  await tela.getByLabel("Comentário").fill("Só quando o cliente perguntar de parcelamento.");
  await tela.getByRole("button", { name: "Pedir ajuste" }).click();
  await expect(tela.getByText("Ajuste pedido", { exact: true })).toBeVisible();
  await propor(LICAO, "Ensinar parcelamento", achado!.id as string);
  await page.reload();
  await expect(tela.getByText("Esta proposta foi trocada por outra.")).toBeVisible();
  await tela.getByRole("link", { name: "Ver a nova" }).click();
  await expect(tela.getByRole("heading", { name: "Ensinar parcelamento" })).toBeVisible();
  const proposta = page.url().split("/").at(-1)!;
  expect(proposta).not.toBe(larga!.id);

  await tela.getByText("Escrever perguntas para o teste").click();
  await tela.getByRole("button", { name: "Adicionar pergunta" }).click();
  await tela.getByLabel("O que o cliente pergunta").fill(PROTEGIDA);
  await tela.getByLabel("Resposta esperada (opcional)").fill("Dizer que chega em três dias úteis.");
  await tela.getByLabel("Esta não pode piorar").check();
  await tela.getByRole("button", { name: "Testar antes de aprovar" }).click();
  await page.waitForURL(/\/ensaios\/[0-9a-f-]{36}$/);
  const ensaio = page.url();
  const doTeste = { proposta_id: proposta };
  const antes = ia.chamadas();
  await expect
    .poll(async () => (await baterRelogio(ia.url), (await lerLinhas("trabalhadores_ensaios", c.org, "situacao", doTeste))[0]!.situacao), { timeout: 120_000 })
    .toMatch(/concluido|falhou/);
  expect(await lerLinhas("trabalhadores_ensaios", c.org, "situacao", doTeste)).toEqual([{ situacao: "concluido" }]);
  // Quatro respostas e duas comparações passaram pelo fornecedor, e nenhuma mensagem saiu.
  expect(ia.chamadas() - antes).toBeGreaterThanOrEqual(6);
  expect(await lerLinhas("messages", c.org, "id", { direction: "outbound" })).toHaveLength(0);
  await expect(tela.getByText("Em 2 perguntas, a versão nova foi melhor em 1, igual em 0 e pior em 1.")).toBeVisible({ timeout: 30_000 });
  for (const texto of ["Vou verificar com a equipe.", PARCELA, ENTREGA, "Fale com a equipe sobre a entrega."]) {
    await expect(tela.getByText(texto, { exact: true })).toBeVisible();
  }
  await expect(tela.getByText("A nova foi melhor", { exact: true })).toBeVisible();
  await expect(tela.getByText("A nova foi pior", { exact: true })).toBeVisible();
  await fotografar(page, "3-lado-a-lado");

  // Quem gerencia vê o teste, e não libera.
  const outra = await browser.newContext({ locale: "pt-BR" });
  outra.on("page", esperarARevelacaoNasCargas);
  const gerente = await outra.newPage();
  await entrar(gerente, await abrirPessoa(c, "manager", "Rui Gerente"));
  await gerente.goto(ensaio);
  await expect(gerente.getByRole("main").getByText("Só um administrador pode liberar.")).toBeVisible();
  await expect(gerente.getByRole("main").getByText("Liberar esta pergunta")).toHaveCount(0);
  await outra.close();

  await tela.getByRole("link", { name: "Voltar para decidir" }).click();
  // A proposta aberta se atualiza sozinha a cada 20 segundos.
  await expect(tela.getByText("Uma pergunta que não pode piorar piorou no teste.")).toBeVisible({ timeout: 30_000 });
  const recusada = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/propostas/${proposta}/decidir`));
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  expect((await recusada).status()).toBeGreaterThanOrEqual(400);
  await expect(tela.getByText("Esperando decisão", { exact: true })).toBeVisible();
  expect(await instrucoesNoAr(c, agente.agente)).toBe(ANTES);
  await fotografar(page, "3-segurada");

  await tela.getByRole("link", { name: "Ver o que piorou" }).click();
  await tela.getByText("Liberar esta pergunta").click();
  await tela.getByLabel("Por que esta piora é aceitável?").fill("O prazo muda por região, e a equipe confirma.");
  await tela.getByRole("button", { name: "Liberar com este motivo" }).click();
  await expect(tela.getByText(/^Liberada por Marina Prado em .*, mesmo tendo piorado\.$/)).toBeVisible();
  await fotografar(page, "3-liberada");
  await tela.getByRole("link", { name: "Voltar para decidir" }).click();

  // Aprova o que está na tela: a impressão guardada na decisão é a da proposta que a pessoa leu.
  await expect(tela.getByText(LICAO).first()).toBeVisible();
  expect(await instrucoesNoAr(c, agente.agente)).toBe(ANTES);
  const decidida = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith(`/propostas/${proposta}/decidir`));
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  const corpo = (await decidida).postDataJSON() as { impressao: string; decisao: string };
  await expect(tela.getByText("Aplicada", { exact: true })).toBeVisible({ timeout: 60_000 });
  const [decisao] = await lerLinhas("trabalhadores_decisoes", c.org, "decisao, impressao, autor", { proposta_id: proposta });
  expect(decisao).toEqual({ decisao: "aprovar", impressao: corpo.impressao, autor: c.usuario });
  expect(await instrucoesNoAr(c, agente.agente)).toContain(LICAO);
  await fotografar(page, "3-publicada");

  await tela.getByRole("button", { name: "Desfazer", exact: true }).click();
  await page.getByRole("button", { name: "Desfazer a mudança" }).click();
  await expect(tela.getByText("Desfeita", { exact: true })).toBeVisible({ timeout: 60_000 });
  expect(await instrucoesNoAr(c, agente.agente)).toBe(ANTES);
  await fotografar(page, "3-desfeita");
});
