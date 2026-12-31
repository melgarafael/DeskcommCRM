import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CampoDeProposta, ItemDaProposta } from "@/lib/trabalhadores/respostas";

const { api, ditas } = vi.hoisted(() => ({ api: { atual: {} as Record<string, unknown> }, ditas: new Set<string>() }));
vi.mock("@/lib/api/client", () => ({ apiClient: new Proxy({}, { get: (_, m: string) => api.atual[m] }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => (ditas.add(s), s) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => ({ activeOrg: { orgId: "o1", currency: "BRL", timezone: "America/Sao_Paulo", role: "admin" } }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
// Só a escolha do modelo de IA lê por aqui, e nesta empresa não há chave nenhuma.
vi.mock("@/lib/agent-engine/db/request-pool", () => ({
  getRequestPool: () => ({ connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => undefined }) }),
}));

import { PropostaNaTela } from "@/components/trabalhadores/PropostaNaTela";
import { Valor } from "@/components/trabalhadores/ValorDeProposta";
import { capacidadesPadraoDoOnboarding } from "@/lib/ai/agents/capacidades-padrao";
import { lerJanelaDeAtendimento } from "@/lib/agent-engine/agent/janela-de-atendimento";
import { lerPublicoDoGatilho } from "@/lib/agent-engine/agent/publico-do-gatilho";
import { conditionCheckSchema } from "@/lib/followup/graph-schema";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalogo";
import { completarItem, padraoDaEtapa, pedidosDentro } from "@/components/trabalhadores/vazios";
import { PLANTAS } from "@/lib/trabalhadores/modelos-plantas";
import { operacaoDe } from "@/lib/trabalhadores/operacoes";
import { camposPedidos } from "@/lib/trabalhadores/propostas/pedidos";
import type { CtxOperacao } from "@/lib/trabalhadores/operacoes/tipos";

import { criarClienteAdminFalso } from "./helpers/cliente-admin-falso";
import { criarApi, montar, proposta, uuid } from "./helpers/tela-de-trabalhadores";

const servidor = criarApi();
const ID = uuid(2);
const ORG = uuid(900);
const EU = uuid(901);

beforeEach(() => {
  servidor.limpar();
  ditas.clear();
  api.atual = servidor.cliente;
});
afterEach(cleanup);

/** Os itens que a prévia de verdade produz, como o banco os devolve. */
async function prever(operacao: string, conteudo: unknown, linhas: Record<string, Record<string, unknown>[]> = {}) {
  const op = operacaoDe(operacao as never)!;
  const { cliente } = criarClienteAdminFalso({
    orgDona: ORG,
    linhas: Object.fromEntries(
      Object.entries({ user_organizations: [{ user_id: EU }], ...linhas }).map(([t, ls]) => [t, ls.map((l) => ({ organization_id: ORG, ...l }))]),
    ),
  });
  const ctx = { admin: cliente, orgId: ORG, ator: { userId: EU }, requestId: "r" } as unknown as CtxOperacao;
  const { itens } = await op.prever(ctx, (op.conteudo as { parse: (v: unknown) => unknown }).parse(conteudo) as never);
  // Na resposta da API, o código da consequência chega em `descricao`.
  const comoNaApi = itens.map((i) => ({ ...i, efeitos: i.efeitos.map(({ codigo, ...e }) => ({ ...e, descricao: codigo })) }));
  return JSON.parse(JSON.stringify(comoNaApi)) as Array<Pick<ItemDaProposta, "alvo_tipo" | "alvo_id" | "acao" | "antes" | "depois" | "efeitos">>;
}

/** O texto de cada item, aberto. */
async function naTela(itens: Awaited<ReturnType<typeof prever>>) {
  const base = proposta().itens[0]!;
  servidor.responder(`get /propostas/${ID}`, {
    data: proposta({ efeitos: itens.flatMap((i) => i.efeitos), itens: itens.map((i, n) => ({ ...base, ...i, id: uuid(50 + n), ordem: n, alvo_rotulo: `Item ${n}`, situacao: "pendente", motivo: null })) }),
  });
  montar(<PropostaNaTela id={ID} />);
  const regiao = await screen.findByRole("region", { name: "O que muda" });
  for (const b of within(regiao).queryAllByRole("button", { expanded: false })) fireEvent.click(b);
  return regiao.textContent!;
}

const no = (id: string, type: string, config: unknown) => ({ id, type, label: `Passo ${id.slice(1)}`, position: { x: 0, y: 0 }, config });
const liga = (id: string, source: string, target: string, condition: unknown = { type: "always" }) => ({ id, source, target, condition, priority: 0 });

describe("o que a prévia produz, na tela de quem aprova", () => {
  it("funil: etapa pelo nome, sem endereço nem identificação, e o vazio diz o que faz", async () => {
    const itens = await prever("operacao.montar", {
      funil: { nome: "Vendas", etapas: [{ nome: "Já conversou", chave: "qualif_1" }, { nome: "Fechou", tipo: "ganho", probabilidade: 50 }, { nome: "Desistiu", tipo: "perda" }] },
      retornos: [{ nome: "Retomar", escada: { mensagens: [{ texto: "Oi, tudo bem?" }] }, gatilho: { kind: "entrou_na_etapa", etapa: "qualif_1" } }],
    });
    expect(itens.map((i) => i.alvo_tipo)).toEqual(["funil", "fluxo_de_retorno"]);
    const texto = await naTela(itens);
    expect(texto).toMatch(/Etapa que dá início.*Já conversou/);
    expect(texto).not.toMatch(/qualif_1|Endereço|Identificação|ja-conversou/);
    expect(texto).toContain("Tempo esperado na etapa, em horas24");
    // Ganho e perda contam 100 e 0 na previsão, mesmo com outro número escrito.
    expect(texto.match(/Chance de fechar \(%\)(Não definida|\d+)/g)).toEqual(["Não definida", "100", "0"].map((v) => `Chance de fechar (%)${v}`));
    expect(texto).toContain("DescriçãoSem descrição");
    expect(texto).toContain("Outras formas de dizerNenhuma: manda sempre o mesmo texto");
  });

  it("a montagem da clínica inteira abre resumida, em poucas linhas por item, e aberta não perde nada", async () => {
    const itens = await prever("operacao.montar", PLANTAS.clinica);
    const base = proposta().itens[0]!;
    servidor.responder(`get /propostas/${ID}`, {
      data: proposta({ itens: itens.map((i, n) => ({ ...base, ...i, id: uuid(50 + n), ordem: n, alvo_rotulo: null, situacao: "pendente", motivo: null })) }),
    });
    montar(<PropostaNaTela id={ID} />);
    const muda = await screen.findByRole("region", { name: "O que muda" });
    const linhas = within(muda).getAllByRole("listitem");
    expect(linhas).toHaveLength(6);
    for (const nome of ["Pacientes", "Primeira consulta", "Retorno", "Procedimento", "Quis marcar e não marcou", "Recepção"]) {
      within(muda).getByRole("checkbox", { name: nome });
      within(muda).getByRole("button", { name: `Ver tudo de ${nome}`, expanded: false });
    }
    expect(muda.textContent).toContain("Etapas: Primeiro contato, Quer marcar, Consulta marcada, Decidindo o tratamento, Em tratamento, Não seguiu");
    expect(muda.textContent).toContain("2 mensagens para o cliente, abra para ler");
    expect(muda.textContent).toMatch(/O que o agente pode fazer: \d+ itens, abra para ver/);
    // Uma frase por linha: o resumo de um item nunca vira a página inteira.
    for (const l of linhas) expect(l.querySelectorAll("span.block").length).toBeLessThanOrEqual(10);
    fireEvent.click(within(muda).getByRole("button", { name: "Abrir todos" }));
    for (const dito of [...PLANTAS.clinica.funil.etapas.map((e) => e.descricao!), PLANTAS.clinica.agente.instrucoes, "Oi! Ainda quer marcar sua consulta?"]) {
      expect(muda.textContent).toContain(dito);
    }
    expect(muda.textContent).not.toMatch(/Antes(nada|Depois)/);
  });

  it("tipo de agendamento, agente e jornada: o que ninguém escreveu também aparece", async () => {
    const itens = await prever("operacao.montar", {
      tipos_de_agendamento: [{ criar: { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person", reminder_enabled: true } }],
      jornadas: [{ jornada: { timezone: "America/Sao_Paulo", windows: [] } }],
      agente: { nome: "Lia", instrucoes: "Atenda com calma e simpatia." },
    });
    expect(itens.map((i) => i.alvo_tipo)).toEqual(["tipo_de_agendamento", "jornada", "agente"]);
    const texto = await naTela(itens);
    for (const visto of [
      "Antecedência mínima, em minutos120",
      "ResponsávelNinguém: só há horário quando alguém escolhe o responsável",
      "Intervalo entre horários, em minutosO mesmo da duração",
      "Outros lembretes, em minutos antesNenhum",
      "HoráriosNenhum: a pessoa recebe conversas a qualquer hora, e a agenda não oferece horário",
      `O que o agente pode fazer${TOOL_CATALOG.find((c) => c.name === capacidadesPadraoDoOnboarding()[0])!.rotulo}`,
      "Modelo de IANenhum: falta uma chave de IA",
    ]) expect(texto).toContain(visto);
  });

  it("agente: sem valor e lista vazia não são a mesma coisa", async () => {
    const [agente, de, para] = [uuid(300), uuid(301), uuid(302)];
    const versao = {
      agent_id: agente, system_prompt: "Atenda com calma.", provider: "anthropic", model: "modelo-1", credential_id: null, tool_ids: [], channel_session_id: null,
      max_steps: 10, token_budget: 50_000, cost_budget_cents: 50, handoff_keywords: ["atendente"], pipeline_ids: [], knowledge_source_ids: [],
      operator_model: "modelo-2", operator_tool_ids: [],
    };
    const itens = await prever("agente.reverter", { agent_id: agente, versao_id: de }, {
      ai_agents: [{ id: agente, name: "Lia", archived_at: null, published_version_id: para }],
      ai_agent_versions: [
        { ...versao, id: para, skill_names: null, inbound_debounce_ms: 5000, trigger_config: null, followup: { enabled: true, flow_pointer_ids: [uuid(400)], send_window: null } },
        {
          ...versao, id: de, skill_names: [], inbound_debounce_ms: null, operator_model: null, handoff_keywords: [], followup: { enabled: true, flow_pointer_ids: [] },
          trigger_config: { filters: { include_tags: [], include_pipeline_ids: [], business_hours: { timezone: "America/Sao_Paulo", start: "08:00", end: "18:00", weekdays: [1] } } },
        },
      ],
    });
    const texto = await naTela(itens);
    for (const visto of [
      "HabilidadesAntesTodasDepoisNenhuma",
      "Espera antes de responderAntes5 sDepoisO tempo padrão da instalação",
      "Modelo de IA do operadorAntesmodelo-2DepoisO mesmo do agente",
      "DepoisNenhuma a mais: o sistema ainda reconhece quem pede uma pessoa",
      "Quando o agente respondeAntesResponde a todos, a qualquer hora",
      "Atende só quem tem estas etiquetasSem restrição",
      "Atende só quem está nestes funisSem restrição",
      "Atende só quem chegou por estas origensSem restrição",
      "Não atende quem tem estas etiquetasNinguém fica de fora",
      "Só responde se a mensagem falar deQualquer assunto",
      "Horário de cada diaO mesmo horário em todos os dias marcados",
      "Pode marcar novos retornos sozinhoSim",
      "Quando o cliente tem horário marcadoAdiar e enviar depois do horário",
    ]) expect(texto).toContain(visto);
  });

  it("retorno: condição em frase, dado do cadastro pelo nome e gatilho com o que vale sem ser escrito", async () => {
    const itens = await prever("retorno.fluxo", {
      nome: "Retomar",
      gatilho: { kind: "silence", params: { threshold_minutes: 60, reentry_pause_minutes: 1440 } },
      grafo: {
        nodes: [
          no("n1", "trigger", {}),
          no("n2", "match_reply", { grace_timeout_ms: 900_000, branches: [{ id: "b1", label: "Aceitou", op: "contains", pattern: "sim" }], save_to: { kind: "lead_custom", key: "interesse" } }),
          no("n3", "action", { mode: "template", template_id: uuid(500), template_values: { "1": { kind: "variavel", chave: "primeiro_nome" }, "2": { kind: "contact_name" } } }),
          no("n4", "internal_task", { titulo: "Ligar", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "high" }),
          no("n5", "condition", {
            combinator: "or",
            checks: [
              { field: "lost_reason", op: "eq", value: "price" },
              { field: "task_status", op: "eq", value: "nao", key: "n4" },
              { field: "last_outcome", op: "neq", value: "no_reply" },
              { field: "steps_taken", op: "gte", value: 1 },
              { field: "lead_date", op: "passou_ha", value: 3, key: "visita" },
              { field: "lead_stage", op: "eq", value: uuid(600) },
            ],
          }),
          no("n6", "end", { outcome: "converted" }),
        ],
        edges: [liga("e1", "n1", "n2"), liga("e2", "n2", "n3"), liga("e3", "n3", "n4"), liga("e4", "n4", "n5"), liga("e5", "n5", "n6")],
      },
    });
    const texto = await naTela(itens);
    for (const visto of [
      "Onde guarda a respostaCampo do negócio (interesse)",
      "Variável 1Só a primeira palavra do nome",
      "Variável 2Nome do contato",
      "O motivo da perda é “Preço”",
      "A tarefa criada por este fluxo ainda não foi concluída (passo 4)",
      "O desfecho do passo anterior não foi “Sem resposta”",
      "O fluxo já deu pelo menos 1 passo",
      "A data do campo já passou há 3 dias ou mais (visita)",
      "O lead está na etapa “Item escolhido”",
      "Só quem tem estas etiquetasSem restrição",
      "No máximo, minutos sem respostaSem limite: pega também quem parou de responder há dias",
      "A pausa conta a partir deÚltima mensagem do cliente",
      "Encerra quando o cliente respondeNão",
    ]) expect(texto).toContain(visto);
    expect(texto.match(/Começa quando/g)).toHaveLength(1); // No gatilho, e só nele.
    expect(texto).not.toMatch(/price|\bnao\b|no_reply|primeiro_nome|\bn\d\b|lead_custom/);
  });

  it("falta ao horário: sem nada escrito, a resposta do cliente encerra", async () => {
    const itens = await prever("retorno.fluxo", { nome: "Faltou", gatilho: { kind: "appointment_no_show" }, escada: { mensagens: [{ texto: "Vamos remarcar?" }] } });
    const texto = await naTela(itens);
    expect(texto).toContain("Tipos de agendamentoQualquer tipo");
    expect(texto).toContain("Encerra quando o cliente respondeSim");
  });

  it("etapa, tarefa e anotação", async () => {
    const funil = uuid(700);
    const etapas = await prever(
      "funil.etapas",
      { funil_id: funil, criar: [{ nome: "Visita" }], alterar: [{ etapa_id: uuid(701), horas: null, agente_id: null }] },
      { crm_pipelines: [{ id: funil }], crm_stages: [{ id: uuid(701), pipeline_id: funil, name: "Novo", slug: "novo", is_archived: false, expected_duration_hours: 48, agent_id: uuid(300) }] },
    );
    const texto = await naTela(etapas);
    expect(texto).toContain("Tempo esperado na etapa, em horasAntes48DepoisNão definido");
    expect(texto).toContain("Agente da etapaAntesItem escolhidoDepoisNenhum: a etapa não escolhe quem atende");
    expect(screen.getByText("Quem entrar nesta etapa pode passar a ser atendido por outro agente.")).toBeTruthy();
    expect(texto).toContain("Vem depois deNenhuma: entra no começo do funil");
    cleanup();

    const anotacao = await naTela(await prever("memoria.anotar", { titulo: "Garagem", texto: "Temos estacionamento." }));
    expect(anotacao).toContain("Vale atéSem prazo: vale até alguém arquivar");
    cleanup();

    const lead = { id: uuid(800), status: "open", stage_id: uuid(701), pipeline_id: funil, contact_id: null, owner_user_id: null, nao_comercial_em: null };
    const tarefa = await naTela(await prever("negocios.tarefa", { negocio_ids: [lead.id], titulo: "Ligar" }, { crm_leads: [lead] }));
    expect(tarefa).toContain("PrazoSem prazo");
    expect(tarefa).toContain("ResponsávelAntesNinguémDepoisNinguém");
    expect(tarefa).toContain("Ainda não respondeu");
  });
});

describe("a tela só afirma um padrão ou um efeito quando ele vale naquele caso", () => {
  const etapaDeGanho = { id: uuid(702), pipeline_id: uuid(700), name: "Fechou", slug: "fechou", is_won: true, is_archived: false, win_probability: 80, expected_duration_hours: 48 };

  it("etapa que já existe: apagar a chance e o prazo não promete o que a previsão e o radar fazem", async () => {
    const texto = await naTela(
      await prever(
        "funil.etapas",
        { funil_id: uuid(700), alterar: [{ etapa_id: etapaDeGanho.id, probabilidade: null, horas: null }] },
        { crm_pipelines: [{ id: uuid(700) }], crm_stages: [etapaDeGanho] },
      ),
    );
    expect(texto).toContain("Chance de fechar (%)Antes80DepoisNão definida");
    expect(texto).not.toMatch(/a previsão|Padrão do sistema/);
  });

  it("retorno comum: os ajustes de roteiro não aparecem, e um caminho por condição não pede todas", async () => {
    const etiqueta = (id: string, value: string) => ({ id, field: "tag", op: "eq", value });
    const itens = async (branching?: "per_check") =>
      prever("retorno.fluxo", {
        nome: "Equipe",
        gatilho: { kind: "silence", params: { threshold_minutes: 60 } },
        grafo: {
          nodes: [
            no("n1", "trigger", {}),
            no("n2", "condition", { combinator: "and", ...(branching ? { branching } : {}), checks: [etiqueta("c1", "vip"), etiqueta("c2", "novo")] }),
            no("n3", "end", { outcome: "converted" }),
          ],
          edges: [liga("e1", "n1", "n2"), liga("e2", "n2", "n3")],
          settings: { somente_interno: true },
        },
      });
    const texto = await naTela(await itens("per_check"));
    expect(texto).toContain("Só para a equipe, sem falar com o clienteSim");
    expect(texto).not.toMatch(/72 horas|Encerra sem resposta depois de|Pode começar de novo/);
    expect(texto).toContain("Um para cada condição");
    expect(texto).not.toContain("O que precisa ser verdade");
    cleanup();
    expect(await naTela(await itens())).toContain("O que precisa ser verdadeTodas as condições");
  });

  it("lembrete só por e-mail, sem o lembrete ligado: o horário gravado fica com o padrão do sistema", async () => {
    const criar = { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" };
    const texto = await naTela(await prever("agenda.tipo", { criar: { ...criar, reminder_email_enabled: true } }));
    expect(texto).toContain("Lembrete por WhatsAppNão");
    expect(texto).toContain("Lembrete por e-mail (só com o lembrete ligado, e quando a mensagem não pode ir)Sim");
    const fechado = document.querySelector("details")!.textContent!;
    const horario = /em minutos antes|Número que manda o lembrete|Modelo do lembrete/;
    expect(fechado).toMatch(horario);
    expect(texto.replace(fechado, "")).not.toMatch(horario);
    cleanup();
    const ligado = await naTela(await prever("agenda.tipo", { criar: { ...criar, reminder_enabled: true } }));
    expect(ligado).toContain("Lembrete, em minutos antes1.440");
    expect(ligado).toContain("quando a mensagem não pode ir)Não");
  });

  it("agente: horário sem dia marcado, chave não escolhida e gatilho sem filtro", async () => {
    const [agente, de, para] = [uuid(300), uuid(301), uuid(302)];
    const semDia = { filters: { business_hours: { timezone: "America/Sao_Paulo", start: "08:00", end: "18:00", weekdays: [] } } };
    const semFiltro = { events: ["message"] };
    // O que a tela diz é o que o atendimento faz.
    expect([lerJanelaDeAtendimento(semDia), lerPublicoDoGatilho(semFiltro)]).toEqual([null, null]);
    const versao = {
      agent_id: agente, system_prompt: "Atenda com calma.", provider: "anthropic", model: "modelo-1", tool_ids: [], channel_session_id: null, max_steps: 10,
      token_budget: 50_000, cost_budget_cents: 50, handoff_keywords: [], pipeline_ids: [], knowledge_source_ids: [], operator_tool_ids: [], followup: null,
    };
    const itens = await prever("agente.reverter", { agent_id: agente, versao_id: de }, {
      ai_agents: [{ id: agente, name: "Lia", archived_at: null, published_version_id: para }],
      ai_agent_versions: [
        { ...versao, id: para, credential_id: uuid(303), trigger_config: semDia },
        { ...versao, id: de, credential_id: null, trigger_config: semFiltro },
      ],
    });
    const texto = await naTela(itens);
    expect(texto).toContain("Dias da semanaNenhum: sem dia marcado, o agente responde a qualquer hora");
    expect(texto).toContain("Quem o agente atendeTodos, a qualquer hora");
    expect(texto).toContain("DepoisNenhuma escolhida: usa a chave da empresa para este fornecedor ou, se não houver, a da instalação");
  });
});

describe("o que foi pedido nunca se recolhe, e o que ninguém pediu continua recolhido", () => {
  /** Os itens como a resposta do servidor os traz: a prévia, mais o que cada um tem de pedido. */
  async function comPedidos(operacao: string, conteudo: unknown, linhas?: Parameters<typeof prever>[2]) {
    const itens = await prever(operacao, conteudo, linhas);
    const lido = (operacaoDe(operacao as never)!.conteudo as { parse: (v: unknown) => unknown }).parse(conteudo);
    const pedidos = camposPedidos({ operacao, conteudo: JSON.parse(JSON.stringify(lido)), itens });
    return itens.map((i, n) => ({ ...i, pedidos: pedidos[n] }));
  }
  const recolhido = () => [...document.querySelectorAll("details")].map((d) => d.textContent).join("|");
  const TIPO = { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" };

  it("a planta inteira: cada parte com um valor pedido igual ao padrão", async () => {
    const itens = await comPedidos("operacao.montar", {
      funil: {
        nome: "Vendas",
        etapas: [{ nome: "Chegou" }, { nome: "Orçamento", probabilidade: null, horas: null }, { nome: "Fechou", tipo: "ganho" }, { nome: "Saiu", tipo: "perda" }],
      },
      tipos_de_agendamento: [{ criar: TIPO }, { criar: { ...TIPO, name: "Retorno", booking_window_days: 60 } }],
      agente: { nome: "Lia", instrucoes: "Atenda com calma e simpatia." },
      retornos: [{ nome: "Retomar", escada: { mensagens: [{ texto: "Oi?" }] }, ao_assumir: "pause" }],
    });
    const [funil, avaliacao, retorno, fluxo, agente] = itens.map(completarItem);
    const etapas = funil!.depois!.etapas as Array<Record<string, CampoDeProposta>>;
    const daEtapa = (n: number) => padraoDaEtapa(etapas[n]!, pedidosDentro(pedidosDentro(funil!.pedidos, "etapas"), n));
    expect(daEtapa(0)).toEqual(expect.arrayContaining(["win_probability", "expected_duration_hours", "description"]));
    expect(daEtapa(1)).not.toEqual(expect.arrayContaining(["win_probability"]));
    expect(daEtapa(1)).not.toEqual(expect.arrayContaining(["expected_duration_hours"]));
    expect(daEtapa(1)).toContain("description");
    expect(avaliacao!.padrao).toContain("booking_window_days");
    expect(retorno!.padrao).not.toContain("booking_window_days");
    expect(retorno!.padrao).toContain("minimum_notice_minutes");
    expect(fluxo!.padrao).toEqual(["send_when_assigned"]);
    expect(agente!.padrao).toContain("descricao");

    await naTela(itens);
    // Das quatro etapas, só a que pediu a chance de fechar a deixa à vista.
    expect(recolhido().match(/Chance de fechar/g)).toHaveLength(3);
  });

  it("etapa, tipo, retorno, mover e tarefa, cada um pela sua operação", async () => {
    const funil = uuid(700);
    const lead = { id: uuid(800), status: "open", stage_id: uuid(701), pipeline_id: funil, contact_id: null, owner_user_id: null, nao_comercial_em: null };
    const etapa = { id: uuid(701), pipeline_id: funil, name: "Novo", slug: "novo", is_archived: false };
    const casos: Array<[string, object, object, string, Parameters<typeof prever>[2]?]> = [
      ["funil.criar", { nome: "Vendas", etapas: [{ nome: "Fechou", tipo: "ganho" }, { nome: "Saiu", tipo: "perda" }] }, { descricao: "" }, "descricao"],
      ["funil.etapas", { funil_id: funil }, {}, "avisar_na_central", { crm_pipelines: [{ id: funil }], crm_stages: [etapa] }],
      ["agenda.tipo", { criar: TIPO }, { criar: { ...TIPO, reminder_enabled: false } }, "reminder_enabled"],
      ["retorno.fluxo", { nome: "Retomar", escada: { mensagens: [{ texto: "Oi?" }] } }, { ao_assumir: "pause" }, "ao_assumir"],
      ["negocios.tarefa", { negocio_ids: [lead.id], titulo: "Ligar" }, { descricao: "" }, "descricao", { crm_leads: [lead] }],
    ];
    for (const [operacao, base, pedido, campo, linhas] of casos) {
      const comEtapa = (extra: object) => (operacao === "funil.etapas" ? { criar: [{ nome: "Visita", ...extra }] } : {});
      const [sem] = (await comPedidos(operacao, { ...base, ...comEtapa({}) }, linhas)).map(completarItem);
      const [com] = (await comPedidos(operacao, { ...base, ...pedido, ...comEtapa({ avisar_equipe: false }) }, linhas)).map(completarItem);
      expect([operacao, sem!.padrao.includes(campo), com!.padrao.includes(campo)]).toEqual([operacao, true, false]);
    }
  });

  it("resposta de um servidor que ainda não diz o que foi pedido continua recolhendo o padrão", () => {
    expect(completarItem({ alvo_tipo: "negocio", acao: "mover", depois: { etapa_id: uuid(1), nota: null } }).padrao).toEqual(["nota"]);
    expect(camposPedidos({ operacao: "negocios.mover", conteudo: null, itens: [{ alvo_tipo: "negocio", acao: "mover" }] })).toEqual([[]]);
  });

  it.each([[[false, true]], [[true, false]]])("no lote, um campo só se recolhe se for padrão em todos (%s)", async (lembretes) => {
    const itens = await comPedidos("operacao.montar", {
      tipos_de_agendamento: lembretes.map((reminder_enabled, n) => ({ criar: { ...TIPO, name: `Tipo ${n}`, reminder_enabled } })),
    });
    const base = proposta().itens[0]!;
    servidor.responder(`get /propostas/${ID}`, {
      data: proposta({ itens: itens.map((i, n) => ({ ...base, ...i, id: uuid(50 + n), ordem: n, alvo_rotulo: `Item ${n}`, situacao: "pendente", motivo: null })) }),
    });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Em todos os {n} itens".replace("{n}", "2"));
    // Com lembrete em um deles, a hora em que ele sai é aviso: fica à vista para os dois.
    expect(recolhido()).not.toContain("Lembrete, em minutos antes");
    expect(document.body.textContent).toContain("Lembrete, em minutos antes1.440");
    expect(recolhido()).toContain("Antecedência mínima");
  });
});

it("a cobrança mensal aparece em dinheiro, em uma frase, e o fim dela também", async () => {
  const mover = (n: number, antes: CampoDeProposta, depois: CampoDeProposta, codigo: string) => ({
    alvo_tipo: "negocio", alvo_id: uuid(800 + n), acao: "mover",
    antes: { cobranca_mensal: antes }, depois: { etapa_id: uuid(701), cobranca_mensal: depois },
    efeitos: [{ classe: "dispara_automacao" as const, descricao: codigo, quantidade: 1 }],
  });
  const texto = await naTela([
    mover(1, null, { valor_cents: 15_050, dia_do_mes: 5, ate: null }, "cria_cobranca_mensal"),
    mover(2, { valor_cents: 9_900, dia_do_mes: 10, ate: "2027-03-10" }, null, "encerra_cobranca_mensal"),
  ]);
  const lido = texto.replaceAll("\u00a0", " ");
  expect(lido).toContain("R$ 150,50 por mês, no dia 5, sem data para acabar");
  expect(lido).toContain("R$ 99,00 por mês, no dia 10, até 10/03/2027");
  expect(lido).toContain("Nenhuma cobrança mensal");
  expect(lido).not.toMatch(/15\.?050|abra para ver/);
  expect(screen.getByText(/Cria uma cobrança mensal no Financeiro/)).toBeTruthy();
  expect(screen.getByText(/Encerra a cobrança mensal/)).toBeTruthy();
});

it("quem nunca teve disponibilidade não é o mesmo que quem está sem horário", () => {
  const dito = (valor: CampoDeProposta) => {
    const { container } = render(<Valor campo="jornada" valor={valor} />);
    return container.textContent;
  };
  expect([dito(null), dito({})]).toEqual(["Nunca teve disponibilidade cadastrada", "Sem horário cadastrado"]);
});

it("toda condição que o retorno aceita tem frase em espanhol, sem código no lugar do valor", () => {
  const { field, op } = conditionCheckSchema.shape;
  let aceitas = 0;
  for (const f of field.options)
    for (const o of op.options)
      for (const value of f === "task_status" ? ["sim", "nao"] : f === "steps_taken" || f === "lead_date" ? [0, 1, 7] : ["azul"]) {
        const check = { field: f, op: o, value };
        if (!conditionCheckSchema.safeParse(check).success) continue;
        aceitas++;
        const { container } = render(<Valor campo="checks" valor={check as CampoDeProposta} />);
        expect(container.textContent).not.toMatch(/\{valor\}/);
      }
  expect(aceitas).toBeGreaterThan(30);
  const semEspanhol = [...ditas].filter((f) => !(DICIONARIO as Record<string, { es?: string }>)[f]?.es);
  expect(semEspanhol).toEqual([]);
});
