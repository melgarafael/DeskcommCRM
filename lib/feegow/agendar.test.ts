import { beforeEach, describe, expect, it, vi } from "vitest";
import { clienteFeegow } from "@/lib/feegow/cliente";
import type { McpContext } from "@/lib/mcp/types";
import type { McpAuthResult } from "@/lib/mcp/auth";
import { criarEfeitoDasEscrituras } from "@/lib/ai/runtime/efeito-das-escritas";
import { lerAgendaDaRevisao } from "@/lib/ai/runtime/recibos-de-agendamento";
import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import { agendarNoFeegow } from "./agendar";

const fake = vi.hoisted(() => ({
  db: vi.fn(),
  conexao: vi.fn(),
  api: vi.fn(),
  handoff: vi.fn(),
  audit: vi.fn(),
  auditMcp: vi.fn(),
}));

vi.mock("@/lib/feegow/conexao", () => ({
  bancoFeegow: fake.db,
  carregarConexao: fake.conexao,
  apiDaConexao: fake.api,
  feegowLigado: () => true,
}));
vi.mock("@/lib/ai/handoff/orchestrator", () => ({ triggerHandoff: fake.handoff }));
vi.mock("@/lib/audit", () => ({ audit: fake.audit }));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: fake.auditMcp }));
vi.mock("@/lib/leads/escopo-de-funil", () => ({
  podeChamarFerramenta: async () => ({ permitido: true }),
  recusaParaOModelo: () => null,
}));
vi.mock("@/lib/mcp/tools", async () => {
  const { feegowTools } = await import("@/lib/mcp/tools/feegow");
  return {
    allTools: feegowTools,
    getToolByName: (name: string) => feegowTools.find((t) => t.name === name),
  };
});

const id = {
  org: "22222222-2222-4222-8222-222222222222",
  contato: "33333333-3333-4333-8333-333333333333",
  conexao: "44444444-4444-4444-8444-444444444444",
  conversa: "55555555-5555-4555-8555-555555555555",
  recibo: "66666666-6666-4666-8666-666666666666",
};
const dia = "2099-03-21";
const horario = "15:00:00";
const selecao = { local_id: 0, especialidade_id: 1, profissional_id: 101, procedimento_id: 3 };
const pedido = {
  contact_id: id.contato,
  connection_id: id.conexao,
  data: dia,
  horario,
  nascimento: "1990-01-01",
  selecao,
  novo_paciente: { nome: "Paciente Fictício", cpf: "52998224725" },
};
const nomeDaTool = "crm_feegow_marcar_consulta";
type Linha = Record<string, unknown>;

function bancoFicticio() {
  const registros: Record<string, Linha[]> = {
    contacts: [
      {
        id: id.contato,
        organization_id: id.org,
        phone_number: "5511900000000",
        kind: "person",
        is_anonymized: false,
      },
    ],
    feegow_recibos: [],
    feegow_cadastros: [],
  };
  const from = (nome: string) => {
    const filtros: Linha = {};
    let alteracao: Linha | undefined;
    let excluir = false;
    const combinar = () =>
      registros[nome]!.filter((linha) =>
        Object.entries(filtros).every(([campo, valor]) => linha[campo] === valor),
      );
    const q = {
      eq: (campo: string, valor: unknown) => {
        filtros[campo] = valor;
        return q;
      },
      match: (valores: Linha) => {
        Object.assign(filtros, valores);
        return q;
      },
      select: () => q,
      maybeSingle: async () => ({ data: combinar()[0] ?? null, error: null }),
      in: async (campo: string, valores: string[]) => ({
        data: combinar().filter((linha) => valores.includes(String(linha[campo]))),
        error: null,
      }),
      update: (dados: Linha) => {
        alteracao = dados;
        return q;
      },
      delete: () => {
        excluir = true;
        return q;
      },
      insert: (dados: Linha) => {
        if (registros[nome]!.length) {
          return {
            error: { code: "23505" },
            select: () => ({ single: async () => ({ error: { code: "23505" } }) }),
          };
        }
        registros[nome]!.push({ id: id.recibo, estado: "enviando", ...dados });
        return {
          error: null,
          select: () => ({ single: async () => ({ data: { id: id.recibo }, error: null }) }),
        };
      },
      single: async () => {
        const linha = combinar()[0];
        if (!linha) return { error: "linha ausente" };
        if (excluir) registros[nome] = registros[nome]!.filter((item) => item !== linha);
        if (alteracao) Object.assign(linha, alteracao);
        return { data: linha, error: null };
      },
      then: (resolve: (value: unknown) => void) => {
        if (alteracao) combinar().forEach((linha) => Object.assign(linha, alteracao));
        resolve({ data: combinar(), error: null });
      },
    };
    return q;
  };
  return { db: { from }, registros };
}

function receptorFicticio(opcoes: { erro?: number; pacienteExiste?: boolean } = {}) {
  let cadastrado = opcoes.pacienteExiste ?? false;
  let solicitouMarcacao = false;
  const json = (content: unknown) => Response.json({ success: true, content });
  return vi.fn<typeof fetch>(async (input, init) => {
    const rota = new URL(String(input));
    expect(rota.origin).toBe("https://api.feegow.com");
    expect((init?.headers as Record<string, string>)["x-access-token"]).toBe("somente-teste");
    if (rota.pathname.endsWith("/appoints/available-schedule")) {
      const livre = opcoes.erro !== 409 || !solicitouMarcacao;
      return json({ profissional_id: { 101: { local_id: [{ [dia]: livre ? [horario] : [] }] } } });
    }
    if (rota.pathname.endsWith("/procedures/list"))
      return json([{ procedimento_id: 3, nome: "Consulta", valor: 25000 }]);
    if (rota.pathname.endsWith("/professional/list"))
      return json([{ profissional_id: 101, nome: "Profissional de teste" }]);
    if (rota.pathname.endsWith("/company/list-local"))
      return json([{ id: 0, local: "Teste", unidade_id: 0 }]);
    if (rota.pathname.endsWith("/patient/list")) {
      return json(
        cadastrado
          ? [
              {
                patient_id: 9,
                nome: "Paciente Fictício",
                celular: "11900000000",
                nascimento: pedido.nascimento,
              },
            ]
          : [],
      );
    }
    if (rota.pathname.endsWith("/patient/create")) {
      expect(JSON.parse(String(init?.body))).toEqual({
        nome_completo: pedido.novo_paciente.nome,
        cpf: pedido.novo_paciente.cpf,
        data_nascimento: pedido.nascimento,
        celular: "11900000000",
      });
      cadastrado = true;
      return json({ paciente_id: 9 });
    }
    if (rota.pathname.endsWith("/appoints/new-appoint")) {
      solicitouMarcacao = true;
      expect(JSON.parse(String(init?.body))).toMatchObject({
        profissional_id: 101,
        paciente_id: 9,
        horario,
        plano: 0,
      });
      if (opcoes.erro) return new Response(null, { status: opcoes.erro });
      return json({ agendamento_id: 173 });
    }
    throw new Error("Rota inesperada no receptor de teste.");
  });
}

let receptor: ReturnType<typeof receptorFicticio>;
const chamadas = (sufixo: string) =>
  receptor.mock.calls.filter(([url]) => String(url).endsWith(sufixo)).length;
function montar(opcoes?: Parameters<typeof receptorFicticio>[0]) {
  const { db, registros } = bancoFicticio();
  receptor = receptorFicticio(opcoes);
  fake.db.mockReturnValue(db);
  fake.conexao.mockResolvedValue({
    id: id.conexao,
    agenda: { unidade_id: 0, fuso: "America/Sao_Paulo", agente_profissional_id: 101 },
    segredo: "somente-teste",
    podeAgendar: true,
  });
  fake.api.mockResolvedValue(clienteFeegow("somente-teste", receptor));
  const ctx = {
    organizationId: id.org,
    contatoDoTurno: id.contato,
    conversaDoTurno: id.conversa,
    requestId: "turno-ficticio",
    role: "ai_operator",
    actor: { type: "ai_agent" },
    supabase: db,
  } as unknown as McpContext;
  return { ctx, registros };
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.handoff.mockResolvedValue({ triggered: true });
});

describe("Feegow 4783 com receptor fictício", () => {
  it("cadastra e marca uma vez, devolvendo o mesmo protocolo ao repetir a seleção", async () => {
    const { ctx } = montar();
    const confirmado = await agendarNoFeegow(pedido, ctx);
    expect(confirmado).toMatchObject({ marcado: true, protocolo_feegow: 173 });
    await expect(agendarNoFeegow(pedido, ctx)).resolves.toEqual(confirmado);
    expect(chamadas("patient/create")).toBe(1);
    expect(chamadas("appoints/new-appoint")).toBe(1);
  });

  it("nega um profissional fora da autorização antes de chamar a API", async () => {
    const { ctx } = montar();
    await expect(
      agendarNoFeegow({ ...pedido, selecao: { ...selecao, profissional_id: 102 } }, ctx),
    ).resolves.toMatchObject({ error: "feegow_profissional" });
    expect(receptor).not.toHaveBeenCalled();
  });

  it("oferece nova vaga após recusa confirmada e horário que ficou indisponível", async () => {
    const { ctx, registros } = montar({ erro: 409, pacienteExiste: true });
    await expect(agendarNoFeegow(pedido, ctx)).resolves.toMatchObject({
      error: "feegow_vaga_indisponivel",
    });
    expect(fake.handoff).not.toHaveBeenCalled();
    expect(registros.feegow_recibos).toEqual([]);
  });

  it("encaminha resposta incerta ao Inbox e impede reenvio", async () => {
    const { ctx, registros } = montar({ erro: 502, pacienteExiste: true });
    await expect(agendarNoFeegow(pedido, ctx)).resolves.toMatchObject({ encaminhado: true });
    expect(fake.handoff).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: id.org,
        conversationId: id.conversa,
      }),
    );
    expect(registros.feegow_recibos?.[0]).toMatchObject({ estado: "incerto" });
    await agendarNoFeegow(pedido, ctx);
    expect(chamadas("appoints/new-appoint")).toBe(1);
  });

  it("leva o mesmo pedido pela ponte real até um protocolo conferido no banco", async () => {
    const { ctx } = montar();
    const efeitos = criarEfeitoDasEscrituras();
    const auth = { role: "ai_operator", scopes: ["mcp:write"] } as McpAuthResult;
    const tools = pickToolsFromMcp({
      ctx,
      auth,
      supabase: ctx.supabase,
      contatoDoTurno: id.contato,
      toolIds: [nomeDaTool],
      handoffToolEnabled: false,
      handoffSignal: { triggered: false },
      modulosLigados: ["feegow"],
      efeitos,
    });
    const retorno = await tools[nomeDaTool]!.execute!(pedido, {
      toolCallId: "teste",
      messages: [],
      context: {},
    });
    expect(retorno).toMatchObject({ protocolo_feegow: 173 });
    const turno = {
      recibos: efeitos.recibosDeAgendamento(),
      geracaoDaAgenda: efeitos.geracaoDeAgendamento(),
      todaEscritaComprovada: efeitos.todaEscritaDaAgendaComprovada(),
      temEvidenciaComercial: false,
      agora: new Date(),
    };
    const escopo = { organizationId: id.org, contactId: id.contato };
    const pool = { query: vi.fn(async () => ({ rows: [] })) } as never;
    await expect(lerAgendaDaRevisao(ctx.supabase, pool, escopo, turno)).resolves.toMatchObject({
      evidencias: [{ fonte: "feegow", data: dia, horario, protocolo_feegow: 173 }],
    });
    await expect(
      lerAgendaDaRevisao(ctx.supabase, pool, { ...escopo, contactId: id.conversa }, turno),
    ).resolves.toMatchObject({ evidencias: [] });
  });
});
