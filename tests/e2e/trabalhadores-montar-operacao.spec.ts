/**
 * Jornada 1: a empresa não tem nada, e uma pessoa sai com agente, instruções, ferramentas, funil,
 * agenda e retornos, tudo por uma proposta que ela leu e aprovou. Depois, um retorno novo: publicar é
 * uma decisão, colocar gente nele é outra, e o tempo passa sem ninguém esperar um dia.
 */
import { PLANTAS } from "@/lib/trabalhadores/modelos-plantas";

import {
  APP,
  abrirCanal,
  abrirCenario,
  abrirConversa,
  abrirProposta,
  banco,
  baterRelogio,
  cadastrarChave,
  cadastrarMaterial,
  contratar,
  darSinalDeVida,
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

test.describe.configure({ mode: "serial", timeout: 240_000 });

let c: Cenario;
let material: string;
test.beforeAll(async () => {
  c = await abrirCenario("Clínica Aurora", undefined, false);
  // O agente nasce com o modelo da chave que a empresa cadastrou em Provedores.
  await cadastrarChave(c);
  material = await cadastrarMaterial(c, "Perguntas da clínica", "Atende convênio?", "Atendemos os convênios da lista da recepção.");
});
test.afterAll(() => fecharCenario(c));

test("da empresa vazia à operação montada", async ({ page }) => {
  await entrar(page, c);
  const tela = page.getByRole("main");
  // O módulo nasce desligado em cada empresa: ligar é a primeira coisa que o administrador faz.
  await page.goto("/app/settings/trabalhadores");
  await tela.getByRole("switch", { name: "Usar trabalhadores nesta empresa" }).click();
  await expect(page.getByText("Trabalhadores ligados.", { exact: true })).toBeVisible();
  await page.goto("/app/trabalhadores");
  await expect(tela.getByText("Uma equipe de IA para melhorar o seu atendimento")).toBeVisible();
  await expect(tela.getByRole("link", { name: "Ver os casos que a IA passou para a sua equipe" })).toHaveAttribute("href", "/app/ai/cases");
  await fotografar(page, "1-primeiro-uso");

  await darSinalDeVida();
  await page.goto("/app/settings/trabalhadores");
  await tela.getByLabel("Entendo que o modo de teste não usa IA de verdade.").check();
  await tela.getByRole("button", { name: "Conectar conta" }).click();
  await expect.poll(async () => (await lerLinhas("trabalhadores_contas", c.org)).length).toBe(1);

  await page.goto("/app/trabalhadores/equipe");
  await tela.getByRole("button", { name: "Usar o modelo Montador para clínicas" }).click();
  await expect(page.getByText("Trabalhador criado.", { exact: true })).toBeVisible();

  const tarefa = await pedirPelaTela(page, { pedido: "Prepare a operação inicial da clínica.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    await e.usar("trabalho_ver");
    const { materiais } = await e.usar<{ materiais: { id: string }[] }>("trabalho_ver_configuracao", { alvo: "conhecimento" });
    const conteudo = { ...PLANTAS.clinica, agente: { ...PLANTAS.clinica.agente, materiais: materiais.map((m) => m.id) } };
    const previa = await e.usar<{ impedimentos: unknown[] }>("trabalho_prever", { operacao: "operacao.montar", conteudo });
    expect(previa.impedimentos).toEqual([]);
    await e.usar("trabalho_propor", {
      operacao: "operacao.montar",
      titulo: "Operação inicial da clínica",
      justificativa: "A empresa ainda não tem funil, agenda, retorno nem agente.",
      conteudo,
    });
  });

  // Nada existe antes da aprovação.
  expect(await lerLinhas("crm_pipelines", c.org, "id", { name: "Pacientes" })).toHaveLength(0);
  const [proposta] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: tarefa });
  await abrirProposta(page, proposta!.id as string);
  await expect(tela.getByText("Consulta marcada").first()).toBeVisible();
  // O documento que a pessoa cadastrou aparece pelo nome, à vista.
  await expect(tela.getByText("Perguntas da clínica").first()).toBeVisible();
  // Código do sistema não aparece para quem decide.
  await expect(tela).not.toContainText(/\b(crm_[a-z_]+|tipo_de_agendamento|fluxo_de_retorno|criar_[a-z]+)\b/);
  await fotografar(page, "1-proposta");
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  await expect(tela.getByText("Aplicada", { exact: true })).toBeVisible({ timeout: 60_000 });
  await fotografar(page, "1-aplicada");

  const [agente] = await lerLinhas("ai_agents", c.org, "id, name, paused_at, published_version_id", { name: "Recepção" });
  expect(agente).toMatchObject({ published_version_id: null });
  expect(agente!.paused_at).not.toBeNull();
  const [versao] = await lerLinhas("ai_agent_versions", c.org, "system_prompt, tool_ids, knowledge_source_ids", { agent_id: agente!.id });
  expect(versao!.system_prompt).toBe(PLANTAS.clinica.agente!.instrucoes);
  expect((versao!.tool_ids as string[]).length).toBeGreaterThan(0);
  expect(versao!.knowledge_source_ids).toEqual([material]);
  const [funil] = await lerLinhas("crm_pipelines", c.org, "id", { name: "Pacientes" });
  expect(await lerLinhas("crm_stages", c.org, "id", { pipeline_id: funil!.id })).toHaveLength(6);
  expect((await lerLinhas("calendar_event_types", c.org, "name")).map((t) => t.name)).toEqual(
    expect.arrayContaining(["Primeira consulta", "Retorno", "Procedimento"]),
  );
  expect(await lerLinhas("followup_flow_pointers", c.org, "id", { name: "Quis marcar e não marcou" })).toHaveLength(1);

  await page.goto("/app/ai/agents");
  await expect(tela.getByText("Recepção").first()).toBeVisible();
  await page.goto(`/app/ai/agents/${agente!.id}`);
  await expect(page.getByTestId(`base-${material}`)).toBeChecked();
  await fotografar(page, "1-material-ligado");

  // O time corrige o agente que acabou de criar, e a mudança fica no rascunho: publicar segue sendo ato de pessoa.
  const ajuste = await pedirPelaTela(page, { pedido: "Avise o prazo de resposta nas instruções do agente.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    await e.usar("trabalho_ver");
    await e.usar("trabalho_propor", {
      operacao: "agente.alterar",
      titulo: "Avisar o prazo de resposta",
      justificativa: "As instruções não dizem em quanto tempo a clínica responde.",
      conteudo: { agent_id: agente!.id, instrucoes: { anexar_ao_final: "Avise que a clínica responde em até um dia." } },
    });
  });
  const [mudanca] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: ajuste });
  await abrirProposta(page, mudanca!.id as string);
  await expect(tela.getByText("Nada muda no atendimento até uma pessoa publicar.").first()).toBeVisible();
  await fotografar(page, "1-ajuste-no-rascunho");
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  await expect(tela.getByText("Aplicada", { exact: true })).toBeVisible({ timeout: 60_000 });
  const versoes = await lerLinhas("ai_agent_versions", c.org, "system_prompt, status", { agent_id: agente!.id });
  expect(versoes).toHaveLength(1);
  expect(versoes[0]).toMatchObject({ status: "draft", system_prompt: expect.stringContaining("responde em até um dia") });
  expect((await lerLinhas("ai_agents", c.org, "published_version_id", { id: agente!.id }))[0]).toEqual({ published_version_id: null });
  await page.goto("/app/ai/followups");
  await expect(tela.getByText("Quis marcar e não marcou").first()).toBeVisible();
  await expect(tela.getByRole("link", { name: "Pedir à equipe de IA" })).toBeVisible();
  await fotografar(page, "1-retornos");
});

test("retorno: publicar, colocar negócios e o tempo passar", async ({ page }) => {
  const RETORNO = "Lembrar do orçamento";
  const canal = await abrirCanal(c);
  const [funil] = await lerLinhas("crm_pipelines", c.org, "id", { name: "Pacientes" });
  const etapas = await lerLinhas("crm_stages", c.org, "id, position", { pipeline_id: funil!.id });
  const etapa = etapas.sort((a, b) => Number(a.position) - Number(b.position))[0]!;
  const conversas = new Map<string, string>();
  for (const nome of ["Paciente fictício um", "Paciente fictício dois", "Paciente que respondeu"]) {
    const { pessoa, conversa } = await abrirConversa(c, canal, nome, [{ de: "cliente", texto: "Vou pensar.", ha: 3 * 1440 }]);
    await gravar("crm_leads", {
      organization_id: c.org, pipeline_id: funil!.id, stage_id: etapa.id, contact_id: pessoa, title: `Orçamento de ${nome}`,
    });
    conversas.set(nome, conversa);
  }
  await contratar(c, "Operador da clínica", ["operador"]);
  await entrar(page, c);
  const tela = page.getByRole("main");
  const abrirADa = async (tarefa: string) => {
    const [proposta] = await lerLinhas("trabalhadores_propostas", c.org, "id", { tarefa_id: tarefa });
    await abrirProposta(page, proposta!.id as string);
  };

  // Primeira decisão: o texto e os tempos. Aprovar publica e não põe ninguém dentro.
  const criar = await pedirPelaTela(page, { pedido: "Prepare um retorno para quem não respondeu o orçamento.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    await e.usar("trabalho_propor", {
      operacao: "retorno.fluxo",
      titulo: "Retorno do orçamento",
      justificativa: "Três pacientes pararam depois do orçamento.",
      conteudo: {
        nome: RETORNO,
        escada: {
          mensagens: [{ texto: "Oi! Ficou alguma dúvida sobre o orçamento?" }, { depois_de_minutos: 1440, texto: "Posso guardar o seu horário?" }],
          espera_da_resposta_minutos: 1440,
        },
      },
    });
  });
  await abrirADa(criar);
  await expect(tela.getByText("Posso guardar o seu horário?").first()).toBeVisible();
  await fotografar(page, "1-retorno-proposto");
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  await expect(tela.getByText("Aplicada", { exact: true })).toBeVisible({ timeout: 60_000 });
  const [fluxo] = await lerLinhas("followup_flow_pointers", c.org, "id, status", { name: RETORNO });
  expect(fluxo!.status).toBe("active");
  const inscritos = () =>
    lerLinhas("followup_enrollments", c.org, "id, contact_id, status, steps_taken, next_eval_at", { pointer_id: fluxo!.id });
  expect(await inscritos()).toHaveLength(0);

  // Segunda decisão: quem entra. Quem respondeu depois da proposta fica de fora sozinho.
  const inscrever = await pedirPelaTela(page, { pedido: "Coloque os orçamentos parados nesse retorno.", tipo: "Preparar mudanças" });
  await trabalhar(async (e) => {
    const { negocios } = await e.usar<{ negocios: { negocio_id: string }[] }>("trabalho_buscar_negocios", { situacao: "aberto", limite: 100 });
    expect(negocios).toHaveLength(3);
    await e.usar("trabalho_propor", {
      operacao: "negocios.inscrever",
      titulo: "Colocar os parados no retorno",
      justificativa: "Nenhum deles respondeu o orçamento.",
      conteudo: { negocio_ids: negocios.map((n) => n.negocio_id), fluxo_id: fluxo!.id },
    });
  });
  const { error } = await banco
    .from("conversations")
    .update({ last_inbound_at: new Date().toISOString() })
    .eq("organization_id", c.org)
    .eq("id", conversas.get("Paciente que respondeu")!);
  if (error) throw error;
  await abrirADa(inscrever);
  await expect(tela.getByRole("button", { name: "Aprovar e aplicar", exact: true })).toBeVisible();
  await fotografar(page, "1-inscricao-proposta");
  await tela.getByRole("button", { name: "Aprovar e aplicar", exact: true }).click();
  await expect(tela.getByText(/^Aplicada/).first()).toBeVisible({ timeout: 60_000 });
  await expect(tela.getByText("O cliente respondeu depois que a proposta foi preparada.")).toBeVisible();
  const dentro = await inscritos();
  expect(dentro).toHaveLength(2);
  // O lote começa amanhã, um de cada vez, e nada sai antes disso.
  for (const i of dentro) expect(Date.parse(i.next_eval_at as string)).toBeGreaterThan(Date.now() + 3_600_000);
  expect(new Set(dentro.map((i) => i.next_eval_at)).size).toBe(2);

  // O dia chega para um deles: só ele anda, e o outro continua esperando a vez.
  const [vez, outro] = dentro;
  const adiantado = await banco
    .from("followup_enrollments")
    .update({ next_eval_at: new Date(Date.now() - 1_000).toISOString() })
    .eq("organization_id", c.org)
    .eq("id", vez!.id);
  if (adiantado.error) throw adiantado.error;
  const passos = async (id: unknown) => Number((await inscritos()).find((i) => i.id === id)!.steps_taken);
  await expect
    .poll(async () => (await baterRelogio(APP, "followup-flow-worker"), passos(vez!.id)), { timeout: 60_000, intervals: [2_000] })
    .toBeGreaterThan(0);
  expect(await passos(outro!.id)).toBe(0);
  await page.goto(`/app/ai/followups/enrollments/${vez!.id}`);
  await expect(tela.getByText(RETORNO).first()).toBeVisible();
  await fotografar(page, "1-retorno-andou");
});
