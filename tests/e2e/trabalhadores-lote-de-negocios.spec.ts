/**
 * Jornada 4: um lote de negócios com quem não pode entrar e quem a pessoa tirou, a tela fechada no
 * meio da aplicação sem repetir nenhuma tarefa, e o resultado medido depois.
 */
import {
  abrirCanal,
  abrirCenario,
  abrirConversa,
  abrirProposta,
  banco,
  baterRelogio,
  contratar,
  entrar,
  fecharCenario,
  fotografar,
  gravar,
  lerLinhas,
  pedirPelaTela,
  trabalhar,
  type Cenario,
} from "./helpers/trabalhadores";
import { expect, test } from "./helpers/test";

test.describe.configure({ mode: "serial", timeout: 300_000 });

/** Mais do que cabe em uma ida ao servidor (25): o resto fica para o relógio. */
const COMERCIAIS = 30;
const TITULO = "Ligar para retomar a conversa";

let c: Cenario;
let canal: string;
const leads: { id: string; pessoa: string; conversa: string }[] = [];
let pessoal: string;
let recusou: { id: string };

test.beforeAll(async () => {
  c = await abrirCenario("Oficina Serrana");
  await contratar(c, "Operador do funil", ["operador"]);
  canal = await abrirCanal(c);
  const [funil] = await gravar("crm_pipelines", { organization_id: c.org, name: "Orçamentos", slug: "orcamentos" });
  const [etapa] = await gravar("crm_stages", {
    organization_id: c.org, pipeline_id: funil!.id, name: "Orçamento enviado", slug: "orcamento-enviado", position: 1,
  });
  const negocio = async (nome: string, contato: Record<string, unknown> = {}) => {
    const { pessoa, conversa } = await abrirConversa(c, canal, nome, [], contato);
    const [lead] = await gravar("crm_leads", {
      organization_id: c.org, pipeline_id: funil!.id, stage_id: etapa!.id, contact_id: pessoa, title: `Orçamento de ${nome}`,
    });
    return { id: lead!.id as string, pessoa, conversa };
  };
  for (let i = 1; i <= COMERCIAIS; i += 1) leads.push(await negocio(`Cliente fictício ${i}`));
  recusou = await negocio("Cliente que pediu para parar", { is_blocked: true });
  pessoal = (await negocio("Contato pessoal fictício")).id;
  // Vira pessoal depois do negócio: é assim que alguém da equipe tira um conhecido do alcance da IA.
  const { error } = await banco.from("contacts").update({ is_personal: true }).eq("organization_id", c.org).eq("display_name", "Contato pessoal fictício");
  if (error) throw error;
});
test.afterAll(() => fecharCenario(c));

const tarefasDaEquipe = () => lerLinhas("crm_tasks", c.org, "id, lead_id", { title: TITULO });

test("lote com exclusões, queda no meio e resultado depois", async ({ page }) => {
  await entrar(page, c);
  const tela = page.getByRole("main");
  const tarefa = await pedirPelaTela(page, { pedido: "Prepare uma tarefa para cada negócio parado.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    const { negocios } = await e.usar<{ negocios: { negocio_id: string }[] }>("trabalho_buscar_negocios", { situacao: "aberto", limite: 100 });
    const ids = negocios.map((n) => n.negocio_id);
    // Quem foi marcado como pessoal nem chega ao trabalhador.
    expect(ids).toHaveLength(COMERCIAIS + 1);
    expect(ids).not.toContain(pessoal);
    await e.usar("trabalho_propor", {
      operacao: "negocios.tarefa",
      titulo: "Retomar os orçamentos parados",
      justificativa: "Nenhum deles tem próximo passo.",
      conteudo: { negocio_ids: ids, titulo: TITULO, prioridade: "medium" },
    });
  });

  const [respondeu, tirado] = [leads[0]!, leads[1]!];
  const [proposta] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: tarefa });
  await abrirProposta(page, proposta!.id as string);
  const itens = tela.getByRole("checkbox");
  // Quem pediu para não receber já vem de fora, com o motivo, e não há o que marcar.
  await expect(tela.getByText("O cliente pediu para não receber mensagens.")).toBeVisible();
  await expect(itens).toHaveCount(COMERCIAIS);
  const [itemTirado] = await lerLinhas("trabalhadores_itens", c.org, "ordem", { proposta_id: proposta!.id, alvo_id: tirado.id });
  const ordens = (await lerLinhas("trabalhadores_itens", c.org, "ordem", { proposta_id: proposta!.id, situacao: "pendente" }))
    .map((i) => i.ordem as number)
    .sort((a, b) => a - b);
  await itens.nth(ordens.indexOf(itemTirado!.ordem as number)).uncheck();
  // Entre a proposta e a aplicação, um cliente responde: ele sai do lote sozinho.
  const { error } = await banco
    .from("conversations")
    .update({ last_inbound_at: new Date().toISOString() })
    .eq("organization_id", c.org)
    .eq("id", respondeu.conversa);
  if (error) throw error;
  // O que é igual em todos aparece uma vez só, no alto.
  await expect(tela.getByRole("heading", { name: `Em todos os ${COMERCIAIS} negócios` })).toBeVisible();
  await expect(tela.getByText(TITULO, { exact: true })).toHaveCount(1);
  await fotografar(page, "4-lote");
  const janela = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await fotografar(page, "4-lote-celular");
  await page.setViewportSize(janela);

  await tela.getByRole("button", { name: `Aprovar e aplicar ${COMERCIAIS - 1} de ${COMERCIAIS}` }).click();
  await expect.poll(async () => (await tarefasDaEquipe()).length, { timeout: 60_000 }).toBeGreaterThan(0);
  // A tela some com o lote pela metade. O relógio termina, e bater de novo não repete nada.
  await page.goto("about:blank");
  const esperados = leads.filter((l) => l !== respondeu && l !== tirado).map((l) => l.id);
  // O pedido abandonado ainda trabalha no servidor, e o relógio só pega o lote quando ele o solta.
  await expect
    .poll(async () => (await baterRelogio(), (await tarefasDaEquipe()).length), { timeout: 60_000 })
    .toBeGreaterThanOrEqual(esperados.length);
  for (let i = 0; i < 3; i += 1) await baterRelogio();
  const criadas = await tarefasDaEquipe();
  expect(criadas.map((t) => t.lead_id).sort()).toEqual(esperados.sort());
  expect(esperados).not.toContain(recusou.id);

  await page.goto(`/app/trabalhadores/propostas/${proposta!.id}`);
  await expect(tela.getByText(/^Aplicada/).first()).toBeVisible();
  await expect(tela.getByText("O cliente respondeu depois que a proposta foi preparada.")).toBeVisible();
  await fotografar(page, "4-aplicada");

  // Metade responde. O prazo da medição é de dois dias: aqui a mudança é levada para dois dias atrás.
  const responderam = leads.filter((l) => esperados.includes(l.id)).slice(0, 14);
  const DIA = 86_400_000;
  const mudanca = Date.now() - 2 * DIA - 60_000;
  const resposta = new Date(mudanca + DIA).toISOString();
  await gravar(
    "messages",
    responderam.map((l) => ({
      organization_id: c.org, conversation_id: l.conversa, channel_session_id: canal, contact_id: l.pessoa, type: "text",
      direction: "inbound", status: "delivered", body: "Oi, quero seguir com o orçamento.", sent_via: "external_device",
      sent_at: resposta, created_at: resposta,
    })),
  );
  const adiantar = await banco
    .from("trabalhadores_avaliacoes")
    .update({ janela_inicio: new Date(mudanca).toISOString(), medir_em: new Date(mudanca + 2 * DIA).toISOString() })
    .eq("organization_id", c.org)
    .eq("indicador", "responderam_no_grupo")
    .select("id, grupo_total");
  if (adiantar.error) throw adiantar.error;
  expect(adiantar.data.map((a) => a.grupo_total)).toEqual([esperados.length]);
  const alvos = await banco
    .from("trabalhadores_avaliacao_alvos")
    .update({ incluido_em: new Date(mudanca).toISOString() })
    .eq("organization_id", c.org)
    .eq("avaliacao_id", adiantar.data[0]!.id);
  if (alvos.error) throw alvos.error;
  await baterRelogio();

  await page.goto(`/app/trabalhadores/resultados?tarefa=${tarefa}`);
  await expect(tela.getByText("Medida", { exact: true })).toBeVisible();
  await expect(tela.getByText(`${esperados.length} no grupo acompanhado`, { exact: false }).first()).toBeVisible();
  await expect(tela.getByText("50%")).toBeVisible();
  await fotografar(page, "4-resultado");
});
