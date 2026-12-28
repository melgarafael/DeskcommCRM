// @vitest-environment node
import { conferirPedido } from "@/lib/assistente-gerencial/conferir-pedido";
vi.mock("@/lib/assistente-gerencial/conferir-pedido", () => ({ conferirPedido: vi.fn() }));
import { continuarJornada } from "@/lib/assistente-gerencial/progresso-do-plano";
import { assinarPlano } from "@/lib/assistente-gerencial/assinatura-do-plano";
import type * as Preparacao from "@/lib/assistente-gerencial/preparar-plano";
import { proporPlano } from "@/lib/assistente-gerencial/preparar-plano";
import { prepararImplantacao } from "@/lib/assistente-gerencial/preparar-implantacao";
import { beforeEach, expect, it, vi } from "vitest";
import { consultarRevisoesDaConversa } from "@/lib/assistente-gerencial/revisoes-da-conversa";
import { POST } from "./route";
// Carregue os módulos reais na coleta. A compilação a frio dentro do primeiro
// caso de permissão podia atravessar o reset dos mocks do caso seguinte.
import "@/lib/assistente-gerencial/catalogo/ferramentas";
import "@/lib/assistente-gerencial/catalogo/ferramentas-de-rotina";
import { investigar } from "@/lib/assistente-gerencial/investigar";
import type * as Investigacao from "@/lib/assistente-gerencial/investigar";
import type * as Prazo from "@/lib/assistente-gerencial/prazo-da-tarefa";
import { proporPrazo } from "@/lib/assistente-gerencial/prazo-da-tarefa";
import { conferirLembrete } from "@/lib/assistente-gerencial/lembrete-da-tarefa";
import { rastrearAtendimento } from "@/lib/assistente-gerencial/atendimento";
import { requireRole } from "@/lib/auth/require-role";
import { responderComIaDaEmpresa } from "@/lib/assistente-gerencial/modelo";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 3).toString("base64") } }));
vi.mock("@/lib/assistente-gerencial/progresso-do-plano", () => ({ continuarJornada: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/preparar-plano", async (original) => ({
  ...(await original<typeof Preparacao>()),
  proporPlano: vi.fn(),
}));
vi.mock("@/lib/assistente-gerencial/preparar-implantacao", () => ({
  prepararImplantacao: vi.fn(),
}));
vi.mock("@/lib/assistente-gerencial/revisoes-da-conversa", () => ({
  consultarRevisoesDaConversa: vi.fn(),
}));
vi.mock("@/lib/assistente-gerencial/investigar", async (original) => ({
  ...(await original<typeof Investigacao>()),
  investigar: vi.fn(),
}));
vi.mock("@/lib/assistente-gerencial/lembrete-da-tarefa", () => ({ conferirLembrete: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/prazo-da-tarefa", async (original) => ({
  ...(await original<typeof Prazo>()),
  proporPrazo: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/assistente-gerencial/habilitado", () => ({
  assistenteHabilitado: async () => true,
}));
vi.mock("@/lib/assistente-gerencial/limite", () => ({
  limiteDeMensagens: async () => ({ allowed: true }),
}));
vi.mock("@/lib/assistente-gerencial/modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("@/lib/assistente-gerencial/atendimento", () => ({ rastrearAtendimento: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
const org = "22222222-2222-4222-8222-222222222222";
const usuario = "33333333-3333-4333-8333-333333333333";
const id = "44444444-4444-4444-8444-444444444444";
const auth = { ok: true, org: { orgId: org, role: "manager" }, user: { id: usuario } };
const corpo = {
  organizacao_da_aba: org,
  usuario_da_aba: usuario,
  caminho: "/app/inbox",
  conversa_id: id,
  mensagens: [{ role: "user", content: "Por que não chegou?" }],
};
function pedir(campos = {}) {
  return POST(
    new Request("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify({ ...corpo, ...campos }),
    }),
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(conferirPedido).mockResolvedValue({ estado: "coberto", pergunta: null });
  vi.mocked(requireRole).mockResolvedValue(auth as never);
  vi.mocked(responderComIaDaEmpresa).mockImplementation(async (parametros) => {
    const executar = parametros.tools?.rastrear_atendimento?.execute;
    if (!executar) throw new Error("Ferramenta de atendimento ausente");
    await executar({}, { toolCallId: "teste", messages: [], context: {} });
    return { result: { text: "Resposta de teste" } } as never;
  });
});
it.each([true, false])(
  "a preparação confere permissão de tarefas: acesso %s",
  async (permitida) => {
    const tarefa = {
      title: "Telefonar",
      description: "Revisar orçamento",
      prazo: null,
      hora: null,
      para_mim: true,
    };
    vi.mocked(requireRole)
      .mockResolvedValueOnce(auth as never)
      .mockResolvedValueOnce(
        (permitida ? auth : { ok: false, response: new Response(null, { status: 403 }) }) as never,
      );
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
      const executar = params.tools?.preparar_tarefa?.execute;
      if (!executar) throw new Error("Modo de preparação sem ferramenta");
      await executar(tarefa, { toolCallId: "tarefa", messages: [], context: {} });
      return { result: { text: "Sem permissão" } } as never;
    });
    const { data } = await (await pedir({ modo: "preparar" })).json();
    expect(requireRole).toHaveBeenLastCalledWith(
      "agent",
      expect.objectContaining({ resource: "crm_tasks" }),
    );
    if (permitida) expect(data.tarefa).toEqual(tarefa);
    else expect(data.tarefa).toBeUndefined();
  },
);

it.each(["orientar", "preparar"])("consulta lembretes em %s sem preparar tarefa", async (modo) => {
  vi.mocked(responderComIaDaEmpresa).mockImplementation(async (params) => {
    const executar = params.tools?.conferir_lembrete?.execute;
    if (!executar) throw new Error("Ferramenta de lembretes ausente");
    await executar({ titulo: "Orçamento" }, { toolCallId: "teste", messages: [], context: {} });
    return { result: { text: "Teste" } } as never;
  });
  vi.mocked(conferirLembrete)
    .mockResolvedValueOnce({ estado: "consulta_indisponivel" } as never)
    .mockResolvedValueOnce({
      preferencias: {},
      situacao: "pending",
      avisos_na_central_para_este_prazo: [],
    } as never);
  const campos = { modo, fuso_local: "America/Sao_Paulo" };
  expect((await (await pedir(campos)).json()).data.fontes).toEqual([]);
  const { data } = await (await pedir(campos)).json();
  expect(data.fontes).toEqual(["lembretes_de_tarefa", "minhas_tarefas", "alertas"]);
  expect(data.tarefa).toBeUndefined();
  expect(conferirLembrete).toHaveBeenCalledWith(
    org,
    usuario,
    expect.any(String),
    "Orçamento",
    "America/Sao_Paulo",
  );
});

it.each([1, 2])(
  "separa os dados da revisão da resposta ao modelo e recusa propostas simultâneas: %s",
  async (quantidade) => {
    const pedido = { titulo: "Ametista", dia: "2040-10-01", hora: "16:00" };
    const proposta = { ...pedido, titulo: "Ametista QA", id, anterior: "antes", versao: "v1" };
    vi.mocked(proporPrazo).mockResolvedValue({ proposta });
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
      expect(params.system).not.toMatch(/Faça comigo|Me oriente/);
      const executar = params.tools?.propor_prazo?.execute;
      if (!executar) throw new Error("Ferramenta ausente");
      for (let i = 0; i < quantidade; i++)
        expect(await executar(pedido, { toolCallId: "prazo", messages: [], context: {} })).toEqual({
          estado: "aguardando_revisao",
        });
      return { result: { text: "Já salvei" } } as never;
    });
    const { data } = await (await pedir({ modo: "preparar" })).json();
    expect(data.prazo).toEqual(quantidade === 1 ? proposta : undefined);
    expect(data.resposta).not.toMatch(/salvei/);
    expect(data.tarefa).toBeUndefined();
  },
);

it("só atribui fonte à leitura bem-sucedida da Inbox", async () => {
  vi.mocked(rastrearAtendimento)
    .mockResolvedValueOnce({ estado: "conversa_indisponivel" } as never)
    .mockResolvedValueOnce({ estado: "saida_localizada", canal: "chat" } as never);
  expect((await (await pedir()).json()).data.fontes).toEqual([]);
  expect((await (await pedir()).json()).data.fontes).toEqual(["atendimento_na_inbox"]);
  expect(rastrearAtendimento).toHaveBeenLastCalledWith({}, org, id, true);
});
it("outra tela e autorização de outra empresa não permitem ler a conversa", async () => {
  expect((await (await pedir({ caminho: "/app/agenda" })).json()).data.fontes).toEqual([]);
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ...auth, org: { orgId: id } } as never);
  expect((await (await pedir()).json()).data.fontes).toEqual([]);
  expect(rastrearAtendimento).not.toHaveBeenCalled();
});
it("sem permissão para execuções só libera a parte autorizada", async () => {
  vi.mocked(requireRole)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce(auth as never)
    .mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) } as never);
  vi.mocked(rastrearAtendimento).mockResolvedValueOnce({
    estado: "execucao_com_acesso_restrito",
    canal: "chat",
  } as never);
  await pedir();
  expect(rastrearAtendimento).toHaveBeenCalledWith({}, org, id, false);
});

it("conclui a investigação sem repetir ferramentas quando o último passo veio sem texto", async () => {
  vi.mocked(investigar).mockImplementationOnce(async (c) => {
    c.referencia({
      nome: "Boas-vindas Jade QA",
      href: "/app/webhooks/automacoes/" + id,
      estado: "Regra pausada",
    });
    return {
      ativa_agora: false,
      ultima_execucao_criada: { estado: "Execução sem sucesso" },
    } as never;
  });
  const modelo = vi.mocked(responderComIaDaEmpresa);
  modelo
    .mockImplementationOnce(async (params) => {
      const ler = params.tools?.investigar_operacao?.execute;
      if (!ler) throw Error("Faltou a investigação");
      await ler(
        { alvo: "regra", nome: "Jade QA" },
        { toolCallId: "regra", messages: [], context: {} },
      );
      return { result: { text: "" } } as never;
    })
    .mockImplementationOnce(async (params) => {
      expect(params.tools).toBeUndefined();
      expect(params.organizationId).toBe(org);
      expect(params.messages.at(-1)?.content).toContain("Execução sem sucesso");
      return {
        result: { text: "Confira a [execução](/app/webhooks/automacoes/" + id + ")." },
      } as never;
    });
  const resposta = await pedir({
    modo: "preparar",
    caminho: "/app/tasks",
    conversa_id: null,
    mensagens: [{ role: "user", content: "O boas-vindas Jade QA não chamou a pessoa. Deu bug?" }],
  });
  const { data } = await resposta.json();
  expect(data.resposta).toBe("Confira a execução.");
  expect(data.referencias[0].estado).toBe("Regra pausada");
  expect(data.tarefa).toBeUndefined();
  expect(modelo).toHaveBeenCalledTimes(2);
});

it.each(["O robô ficou quieto depois da Júlia", "Tava atendendo e de repente parou"])(
  "entrega o relato livre ao modelo e aceita o pedido de esclarecimento: %s",
  async (relato) => {
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
      expect(params.messages).toEqual([{ role: "user", content: relato }]);
      expect(Object.keys(params.tools ?? {}).sort()).toEqual([
        "conferir_estrutura",
        "conferir_lembrete",
        "conferir_rotina",
        "conferir_telas",
        "consultar_agenda_e_canais",
        "consultar_areas",
        "consultar_atendimento",
        "consultar_clinica",
        "consultar_comercial",
        "consultar_configuracao_de_ia",
        "consultar_etiquetas",
        "consultar_fila",
        "consultar_gestao_da_empresa",
        "consultar_implantacao",
        "consultar_manual",
        "consultar_modulo",
        "consultar_nome_de_preferencia",
        "consultar_operacao",
        "consultar_operacao_ia",
        "consultar_oportunidade",
        "consultar_preferencias",
        "consultar_registro_comercial",
        "consultar_revisoes_salvas",
        "consultar_rotina_do_negocio",
        "consultar_tarefas_da_equipe",
        "consultar_venda",
        "descobrir_operacoes",
        "diagnosticar_tarefa_da_regra",
        "ensaiar_followup",
        "ensaiar_rotina",
        "investigar_operacao",
        "perguntar_ao_operador",
        "rastrear_atendimento",
      ]);
      expect(await params.pararQuando?.({ steps: [] })).toBe(false);
      const perguntar = params.tools?.perguntar_ao_operador?.execute;
      if (!perguntar) throw new Error("Esperava a ferramenta de esclarecimento");
      await perguntar(
        {
          pergunta: "Onde você percebeu isso?",
          sugestoes: ["Na Inbox", "Na Inbox", "Em um teste"],
        },
        { toolCallId: "pergunta", messages: [], context: {} },
      );
      expect(await params.pararQuando?.({ steps: [] })).toBe(true);
      return { result: { text: "" } } as never;
    });
    const res = await pedir({ conversa_id: null, mensagens: [{ role: "user", content: relato }] });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({
      resposta: "Onde você percebeu isso?",
      sugestoes: ["Na Inbox", "Em um teste"],
      fontes: [],
    });
    expect(rastrearAtendimento).not.toHaveBeenCalled();
  },
);

it("se o modelo pergunta e propõe no mesmo turno, aguarda a resposta sem oferecer a tarefa", async () => {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
    const perguntar = params.tools?.perguntar_ao_operador?.execute;
    const preparar = params.tools?.preparar_tarefa?.execute;
    if (!perguntar || !preparar) throw new Error("Faltou uma ferramenta de preparação");
    await Promise.all([
      preparar(
        { title: "Ligar", description: "", prazo: null, hora: null, para_mim: false, busca: null },
        { toolCallId: "tarefa", messages: [], context: {} },
      ),
      perguntar(
        { pergunta: "Em qual dia?", sugestoes: ["Amanhã"] },
        { toolCallId: "pergunta", messages: [], context: {} },
      ),
    ]);
    return { result: { text: "" } } as never;
  });
  const { data } = await (await pedir({ modo: "preparar" })).json();
  expect(data.resposta).toBe("Em qual dia?");
  expect(data.sugestoes).toEqual(["Amanhã"]);
  expect(data).not.toHaveProperty("tarefa");
});

it("aceita uma resposta livre à oferta da IA e só devolve o rascunho", async () => {
  const mensagens = [
    { role: "user", content: "Queria lembrar de conferir o estoque." },
    {
      role: "assistant",
      content: "Quer que eu explique ou prepare a tarefa de conferir o estoque?",
    },
    { role: "user", content: "Deixa ela montada pra mim" },
  ];
  const tarefa = {
    title: "Conferir o estoque",
    description: "",
    prazo: null,
    hora: null,
    para_mim: true,
  };
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
    expect(params.messages).toEqual(mensagens);
    expect(params.system).not.toMatch(/Faça comigo|Me oriente/);
    expect(params.system).toContain("dúvida entre ensinar e fazer");
    expect(params.tools?.propor_plano?.execute).toBeTypeOf("function");
    expect(params.tools?.propor_prazo?.execute).toBeTypeOf("function");
    const preparar = params.tools?.preparar_tarefa?.execute;
    if (!preparar) throw new Error("Esperava a preparação do formulário");
    await preparar({ ...tarefa, busca: null }, { toolCallId: "tarefa", messages: [], context: {} });
    return { result: { text: "" } } as never;
  });
  const res = await pedir({ modo: "conversar", mensagens });
  expect(res.status).toBe(200);
  expect((await res.json()).data.tarefa).toMatchObject(tarefa);
});

it("não apresenta só a última de duas tarefas pedidas em paralelo", async () => {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
    const preparar = params.tools?.preparar_tarefa?.execute;
    if (!preparar) throw new Error("Esperava o formulário");
    await Promise.all(
      ["Ligar", "Enviar orçamento"].map((title) =>
        preparar(
          { title, description: "", prazo: null, hora: null, para_mim: true, busca: null },
          { toolCallId: title, messages: [], context: {} },
        ),
      ),
    );
    return { result: { text: "" } } as never;
  });
  const { data } = await (await pedir({ modo: "conversar" })).json();
  expect(data.resposta).toBe("Qual mudança você quer revisar primeiro?");
  expect(data).not.toHaveProperty("tarefa");
  expect(data).not.toHaveProperty("plano");
});
it.each(["conversar", "orientar"])(
  "retoma sem executar e só devolve contagens ao modelo em %s",
  async (modo) => {
    const abrir = modo === "conversar";
    const resumo = { revisoes_abertas: 1, revisoes_concluidas: 0 };
    const plano = revisaoDeTeste();
    vi.mocked(consultarRevisoesDaConversa).mockResolvedValueOnce({
      resumo,
      ...(abrir && { recuperada: { plano, incerto: true, alterados: [2] } }),
    } as never);
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
      const executar = params.tools?.consultar_revisoes_salvas?.execute;
      if (!executar) throw Error("Faltou consultar revisões");
      expect(
        await executar(
          { acao: "abrir_unica" },
          { toolCallId: "retomar", messages: [], context: {} },
        ),
      ).toEqual(resumo);
      return { result: { text: "Uma revisão pendente." } } as never;
    });
    const { data } = await (
      await pedir({ modo, mensagens: [{ role: "user", content: "Quero continuar de onde parei" }] })
    ).json();
    expect(consultarRevisoesDaConversa).toHaveBeenCalledWith(
      expect.objectContaining({ org, usuario }),
      abrir,
    );
    expect(data.plano).toEqual(abrir ? plano : undefined);
    expect(data.revisao_recuperada).toEqual(abrir ? { incerto: true, alterados: [2] } : undefined);
  },
);

it("propõe a implantação inteira pela conversa e não devolve o plano ao modelo", async () => {
  const plano = revisaoDeTeste();
  vi.mocked(prepararImplantacao).mockResolvedValueOnce(plano as never);
  const pedido = {
    recursos: [
      { recurso: "funil" as const, nome: "Peças", etapas_abertas: ["Pedido", "Orçamento"] },
    ],
  };
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
    const propor = params.tools?.preparar_implantacao?.execute;
    if (!propor) throw Error("Esperava implantação");
    expect(await propor(pedido, { toolCallId: "configurar", messages: [], context: {} })).toEqual({
      estado: "aguardando_confirmacao",
    });
    return { result: { text: "" } } as never;
  });
  const { data } = await (
    await pedir({
      modo: "conversar",
      mensagens: [{ role: "user", content: "Monte o funil de peças." }],
    })
  ).json();
  expect(prepararImplantacao).toHaveBeenCalledWith(
    expect.objectContaining({ org, usuario }),
    pedido,
  );
  expect(data.plano).toEqual(plano);
  expect(data.tarefa).toBeUndefined();
});

it("oferece ao modelo uma ferramenta de preparação para cada operação recuperada, sem gravar", async () => {
  const { operacoes, preparacao } =
    await import("@/lib/assistente-gerencial/catalogo/operacoes-revisaveis");
  expect(new Set(operacoes.map((o) => o.id)).size).toBe(80);
  expect(preparacao).toMatchObject({
    tarefa_de_entrada: "propor_rotina",
    estado_regra: "propor_plano",
    editar_instrucao_agente: "preparar_agente",
  });
  expect(preparacao).toMatchObject({
    criar_resposta: "revisar_operacao",
    editar_resposta: "revisar_operacao",
    incluir_excecao: "revisar_operacao",
    remover_excecao: "revisar_operacao",
  });
  expect(preparacao).toMatchObject({
    criar_entrada: "revisar_operacao",
    redirecionar_entrada: "revisar_operacao",
    estado_entrada: "revisar_operacao",
    editar_negocio: "revisar_operacao",
  });
  expect(preparacao).toMatchObject({
    criar_etapa: "revisar_etapa_do_funil",
    renomear_etapa: "revisar_etapa_do_funil",
    arquivar_etapa: "revisar_etapa_do_funil",
    testar_agente: "preparar_agente",
    publicar_agente: "revisar_versao_do_agente",
    reverter_agente: "revisar_versao_do_agente",
  });
  expect(operacoes.map((o) => o.id).sort()).toEqual(Object.keys(preparacao).sort());
  const ferramentas = new Set<string>([
    ...Object.values(preparacao),
    "propor_rotina",
    "preparar_agente",
    "preparar_vinculo_da_regra",
    "preparar_etiqueta_da_regra",
    "preparar_operacoes_da_empresa",
    "preparar_retomada",
    "propor_publicacao",
    "propor_espera",
  ]);
  const leituras = ["ensaiar_rotina", "ensaiar_followup", "conferir_rotina"];
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    for (const nome of [...ferramentas, ...leituras])
      expect(tools?.[nome]?.execute, nome).toBeTypeOf("function");
    for (const o of operacoes)
      expect(tools?.[preparacao[o.id]]?.execute, o.id).toBeTypeOf("function");
    return { result: { text: "Aguardo o pedido." } } as never;
  });
  const res = await pedir({ modo: "preparar" });
  expect(res.status).toBe(200);
  expect((await res.json()).data.plano).toBeUndefined();
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    for (const nome of leituras) expect(tools?.[nome]?.execute, nome).toBeTypeOf("function");
    for (const t of ferramentas) expect(tools?.[t], t).toBeUndefined();
    expect(tools?.descobrir_operacoes?.execute).toBeTypeOf("function");
    return { result: { text: "Posso orientar." } } as never;
  });
  expect((await pedir({ modo: "orientar" })).status).toBe(200);
});

const objetivo = {
  objetivo: "Organizar a oficina",
  partes: [
    { resultado: "Montar o funil da oficina", via: "implantacao" },
    { resultado: "Abrir o negócio de Lia", via: "operacao" },
  ],
} as const;
const pedidoComposto = {
  modo: "conversar",
  mensagens: [{ role: "user", content: "Inclua a Lia na oficina, mas crie o funil antes." }],
};
const ferramentas = { toolCallId: "teste", messages: [], context: {} };
const nomeFunil = { recurso: "funil", nome: "Oficina", etapas_abertas: ["Entrada", "Orçamento"] };
function revisaoDeTeste() {
  return assinarPlano({
    id,
    org,
    usuario,
    vence: new Date(Date.now() + 600000).toISOString(),
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos: [
      {
        tipo: "implantacao",
        modo: "criar",
        conteudo: { recurso: "funil", nome: "Oficina", etapas_abertas: ["Entrada", "Orçamento"] },
        id,
        anterior: null,
        fluxo_id: null,
        materiais: [],
        destino: null,
        etapas: [],
      },
    ],
  });
}
it("reorganiza uma colisão entre áreas uma única vez e prepara só a primeira revisão", async () => {
  const p = revisaoDeTeste();
  vi.mocked(prepararImplantacao).mockResolvedValue(p);
  vi.mocked(proporPlano).mockResolvedValue({ plano: p } as never);
  let chamadas = 0;
  vi.mocked(responderComIaDaEmpresa).mockImplementation(async ({ tools, system, messages }) => {
    expect(messages).toEqual(pedidoComposto.mensagens);
    if (++chamadas === 1) {
      await tools!.propor_plano!.execute!({ publico: null, passos: [] }, ferramentas);
    } else {
      expect(system).toContain("Reorganize");
      await tools!.organizar_objetivo!.execute!(objetivo, ferramentas);
    }
    await tools!.preparar_implantacao!.execute!({ recursos: [nomeFunil] }, ferramentas);
    return { result: { text: "Tudo pronto" } } as never;
  });
  const { data } = await (await pedir(pedidoComposto)).json();
  expect(chamadas).toBe(2);
  expect(data.plano.dados.jornada).toEqual({ ...objetivo, indice: 0, anterior: null });
  expect(data.plano.assinatura).not.toBe(p.assinatura);
  expect(data.demais_revisoes).toBeUndefined();
  expect(data.resposta).not.toContain("Tudo pronto");
});
it("uma dependência inválida impede chamar a IA e orientação não avança", async () => {
  vi.mocked(continuarJornada).mockRejectedValueOnce(new Error("privado"));
  const r = await pedir({ ...pedidoComposto, continuar_de: id });
  expect(r.status).toBe(409);
  expect(await r.text()).not.toContain("privado");
  expect((await pedir({ continuar_de: id })).status).toBe(422);
  expect(responderComIaDaEmpresa).not.toHaveBeenCalled();
});
it("preserva o objetivo ao pedir detalhes, sem expor o recibo nem trocar a parte", async () => {
  vi.mocked(continuarJornada).mockResolvedValue({
    jornada: { ...objetivo, indice: 1, anterior: id, partes: [...objetivo.partes] },
    efeitos: [{ tipo: "funil", avisos: 0 }],
  });
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools, messages }) => {
    expect(tools?.organizar_objetivo).toBeUndefined();
    expect(JSON.stringify(messages)).not.toContain(id);
    expect(JSON.stringify(messages)).toContain("Abrir o negócio de Lia");
    await tools!.perguntar_ao_operador!.execute!(
      { pergunta: "Qual Lia?", sugestoes: [] },
      ferramentas,
    );
    return { result: { text: "" } } as never;
  });
  const r = await pedir({ ...pedidoComposto, continuar_de: id });
  expect((await r.json()).data).toMatchObject({ resposta: "Qual Lia?", continuar_de: id });
});

it.each([false, true])(
  "só insere uma dependência após consultar o CRM, consulta %s",
  async (consultou) => {
    const partes = [
      { resultado: "Configurar o atendimento", via: "rotina" as const },
      objetivo.partes[1],
    ];
    vi.mocked(continuarJornada).mockResolvedValue({
      jornada: { ...objetivo, indice: 1, anterior: id, partes },
      efeitos: [{ tipo: "agente", avisos: 0 }],
    });
    vi.mocked(investigar).mockResolvedValueOnce({ destino: "Funil ausente" } as never);
    vi.mocked(prepararImplantacao).mockResolvedValueOnce(revisaoDeTeste());
    const motivo = "Falta o funil usado pela regra da oficina.";
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
      if (consultou)
        await tools!.investigar_operacao!.execute!({ alvo: "regra", nome: "Oficina" }, ferramentas);
      await tools!.incluir_pre_requisito!.execute!(
        { motivo, requisito: objetivo.partes[0] },
        ferramentas,
      );
      await tools!.preparar_implantacao!.execute!({ recursos: [nomeFunil] }, ferramentas);
      return { result: { text: "Revisar." } } as never;
    });
    const { data } = await (await pedir({ ...pedidoComposto, continuar_de: id })).json();
    if (!consultou) {
      expect(data.plano).toBeUndefined();
      expect(data.continuar_de).toBe(id);
    } else {
      expect(data.plano.dados.jornada).toMatchObject({
        anterior: id,
        indice: 1,
        ajuste: motivo,
        partes: [partes[0], objetivo.partes[0], partes[1]],
      });
    }
  },
);

it.each([false, true])(
  "preserva a pergunta e só sintetiza se conferiu a regra (%s)",
  async (visivel) => {
    const modelo = vi.mocked(responderComIaDaEmpresa);
    vi.mocked(investigar).mockResolvedValueOnce(
      visivel ? ({ ativa_agora: false } as never) : ({ estado: "nenhuma_regra_visivel" } as never),
    );
    const pergunta = "Qual é o contato?";
    modelo
      .mockImplementationOnce(async ({ tools }) => {
        await tools!.investigar_operacao!.execute!({ alvo: "regra", nome: "Chaves" }, ferramentas);
        await tools!.perguntar_ao_operador!.execute!(
          { pergunta, sugestoes: ["Localizar depois"] },
          ferramentas,
        );
        return { result: { text: "" } } as never;
      })
      .mockImplementationOnce(async ({ tools, messages }) => {
        expect(tools).toBeUndefined();
        expect(messages.at(-1)?.content).toContain('"ativa_agora":false');
        return { result: { text: "A regra está pausada." } } as never;
      });
    const { data } = await (
      await pedir({ modo: "conversar", caminho: "/app/tasks", conversa_id: null })
    ).json();
    expect(data.resposta).toBe(visivel ? "A regra está pausada.\n\n" + pergunta : pergunta);
    expect(data.sugestoes).toEqual(["Localizar depois"]);
    expect(data.plano).toBeUndefined();
    expect(modelo).toHaveBeenCalledTimes(visivel ? 2 : 1);
  },
);

it.each([
  { por: "etiqueta", etiqueta: "Outra", dia_do_cadastro: "2026-12-20" },
  { por: "etiqueta", etiqueta: "Indicação", dia_do_cadastro: null },
  { por: "nomes", nomes: ["Lia"] },
])("recusa trocar a seleção na retomada antes de consultar contatos (%j)", async (publico) => {
  vi.mocked(continuarJornada).mockResolvedValue({
    jornada: {
      ...objetivo,
      indice: 1,
      anterior: id,
      partes: [
        objetivo.partes[0],
        {
          via: "operacao",
          resultado: "Abrir as matrículas",
          filtro: { etiqueta: "Indicação", dia_do_cadastro: "2026-12-20" },
        },
      ],
    },
    efeitos: [{ tipo: "funil", avisos: 0 }],
  });
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    await tools!.propor_plano!.execute!(
      { publico, passos: [{ tipo: "negocio", funil: "Oficina", etapa: null, titulo: "Visita" }] },
      ferramentas,
    );
    return { result: { text: "Revisar." } } as never;
  });
  const { data } = await (await pedir({ ...pedidoComposto, continuar_de: id })).json();
  expect(proporPlano).not.toHaveBeenCalled();
  expect(data.plano).toBeUndefined();
  expect(data.continuar_de).toBe(id);
  expect(data.resposta).toContain("Peça uma nova revisão");
});

it.each(["coberto", "falta"] as const)(
  "refaz uma proposta incompleta uma vez e só expõe o que foi conferido (%s)",
  async (estado) => {
    const p = revisaoDeTeste();
    vi.mocked(prepararImplantacao).mockResolvedValue(p);
    vi.mocked(conferirPedido)
      .mockResolvedValueOnce({ estado: "falta", pergunta: null })
      .mockResolvedValueOnce({ estado, pergunta: null });
    vi.mocked(responderComIaDaEmpresa).mockImplementation(async ({ tools, system }) => {
      if (system.includes("segunda leitura"))
        await tools!.organizar_objetivo!.execute!(objetivo, ferramentas);
      await tools!.preparar_implantacao!.execute!({ recursos: [nomeFunil] }, ferramentas);
      return { result: { text: "Tudo pronto" } } as never;
    });
    const { data } = await (await pedir(pedidoComposto)).json();
    expect(conferirPedido).toHaveBeenCalledTimes(2);
    expect(responderComIaDaEmpresa).toHaveBeenCalledTimes(2);
    expect(data.resposta).not.toContain("Tudo pronto");
    if (estado === "coberto") expect(data.plano.dados.jornada.partes).toHaveLength(2);
    else {
      expect(data.resposta).toContain("Nenhuma nova ação");
      expect(data.plano).toBeUndefined();
      expect(data.demais_revisoes).toBeUndefined();
    }
  },
);
it("pergunta sem oferecer a revisão quando o destino é ambíguo", async () => {
  vi.mocked(prepararImplantacao).mockResolvedValueOnce(revisaoDeTeste());
  vi.mocked(conferirPedido).mockResolvedValueOnce({
    estado: "perguntar",
    pergunta: "Qual oficina?",
  });
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    await tools!.preparar_implantacao!.execute!({ recursos: [nomeFunil] }, ferramentas);
    return { result: { text: "" } } as never;
  });
  const { data } = await (await pedir(pedidoComposto)).json();
  expect(data.resposta).toContain("Qual oficina?");
  expect(data.plano).toBeUndefined();
  expect(responderComIaDaEmpresa).toHaveBeenCalledTimes(1);
});

it("não troca a conferência que faltou por uma promessa em texto livre", async () => {
  vi.mocked(prepararImplantacao).mockResolvedValueOnce(revisaoDeTeste());
  vi.mocked(conferirPedido).mockResolvedValueOnce({ estado: "divergencia", pergunta: null });
  vi.mocked(responderComIaDaEmpresa)
    .mockImplementationOnce(async ({ tools }) => {
      await tools!.preparar_implantacao!.execute!({ recursos: [nomeFunil] }, ferramentas);
      return { result: { text: "" } } as never;
    })
    .mockResolvedValueOnce({ result: { text: "Resolvi tudo" } } as never);
  const { data } = await (await pedir(pedidoComposto)).json();
  expect(data.resposta).not.toContain("Resolvi tudo");
  expect(data.resposta).toContain("Nenhuma nova ação");
  expect(data.plano).toBeUndefined();
});

it("compõe pedidos paralelos da mesma implantação em uma só revisão e confere o conjunto", async () => {
  const preparar = vi.mocked(prepararImplantacao).mockResolvedValueOnce(revisaoDeTeste());
  const segundo = { ...nomeFunil, nome: "Oficina secundária" };
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    await Promise.all(
      [nomeFunil, segundo].map((f) =>
        tools!.preparar_implantacao!.execute!({ recursos: [f] }, ferramentas),
      ),
    );
    return { result: { text: "" } } as never;
  });
  const { data, meta } = await (await pedir(pedidoComposto)).json();
  expect(preparar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ org, usuario }), {
    recursos: [nomeFunil, segundo],
  });
  expect(conferirPedido).toHaveBeenCalledOnce();
  expect(meta.resultado.estado).toBe("revisao");
  expect(data.plano.dados.conferidos).toEqual([]);
});
