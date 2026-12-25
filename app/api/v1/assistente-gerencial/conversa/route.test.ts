// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "./route";
import { rastrearAtendimento } from "@/lib/assistente-gerencial/atendimento";
import { requireRole } from "@/lib/auth/require-role";
import { responderComIaDaEmpresa } from "@/lib/assistente-gerencial/modelo";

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

it.each(["O robô ficou quieto depois da Júlia", "Tava atendendo e de repente parou"])(
  "entrega o relato livre ao modelo e aceita o pedido de esclarecimento: %s",
  async (relato) => {
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async (params) => {
      expect(params.messages).toEqual([{ role: "user", content: relato }]);
      expect(Object.keys(params.tools ?? {}).sort()).toEqual([
        "consultar_manual",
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
        { title: "Ligar", description: "", prazo: null, hora: null, para_mim: false },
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
    const preparar = params.tools?.preparar_tarefa?.execute;
    if (!preparar) throw new Error("Esperava a preparação do formulário");
    await preparar(tarefa, { toolCallId: "tarefa", messages: [], context: {} });
    return { result: { text: "" } } as never;
  });
  const res = await pedir({ modo: "conversar", mensagens });
  expect(res.status).toBe(200);
  expect((await res.json()).data.tarefa).toMatchObject(tarefa);
});
