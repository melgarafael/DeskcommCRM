import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "@/lib/mcp/types";

const fake = vi.hoisted(() => ({
  api: {
    catalogo: vi.fn(),
    profissionaisDisponiveis: vi.fn(),
    vagas: vi.fn(),
  },
  conexao: vi.fn(),
}));

vi.mock("@/lib/feegow/conexao", () => ({
  apiDaConexao: vi.fn().mockResolvedValue(fake.api),
  bancoFeegow: vi.fn().mockReturnValue({}),
  carregarConexao: fake.conexao,
  feegowLigado: () => true,
}));

vi.mock("@/lib/feegow/agendar", async () => {
  const { z } = await import("zod");
  return {
    agendarNoFeegow: vi.fn(),
    pedidoFeegow: z.strictObject({}),
    telefoneDoContato: vi.fn(),
  };
});

vi.mock("@/lib/feegow/cliente", async () => {
  const original =
    await vi.importActual<typeof import("@/lib/feegow/cliente")>("@/lib/feegow/cliente");
  return {
    ...original,
    agoraNaClinica: () => "2099-03-20 09:00:00",
    conferirSelecaoFeegow: vi.fn().mockResolvedValue(true),
  };
});

const agenda = {
  unidade_id: 1,
  local_id: 1,
  profissional_id: 1,
  especialidade_id: 10,
  procedimento_id: 3,
  fuso: "America/Sao_Paulo",
  agente_pode_consultar: true,
  agente_profissional_id: 1,
  operacoes_catalogo: [
    "profissionais",
    "especialidades",
    "profissionais_disponiveis",
    "calendario",
  ],
};
const conexao = { id: "conexao-teste", agenda, segredo: "segredo-teste", podeAgendar: false };
const contexto = {} as McpContext;
const selecao = { local_id: 1, especialidade_id: 10, profissional_id: 2, procedimento_id: 3 };
const profissionais = [
  { id: 1, nome: "Profissional A", unidade_id: 1, valor_centavos: null, planos: [] },
  { id: 2, nome: "Profissional B", unidade_id: 1, valor_centavos: null, planos: [] },
];

async function carregarFerramentas() {
  const { feegowTools } = await import("./feegow");
  return feegowTools;
}

function ferramenta(ferramentas: Awaited<ReturnType<typeof carregarFerramentas>>, nome: string) {
  const encontrada = ferramentas.find((item) => item.name === nome);
  if (!encontrada) throw new Error(`Ferramenta ausente: ${nome}`);
  return encontrada;
}

describe("trava do profissional autorizado nas leituras do Feegow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.conexao.mockResolvedValue({ ...conexao, agenda: { ...agenda } });
    fake.api.catalogo.mockResolvedValue(profissionais);
    fake.api.profissionaisDisponiveis.mockResolvedValue([1, 2]);
    fake.api.vagas.mockResolvedValue([{ data: "2099-03-21", horario: "10:00:00" }]);
  });

  it("recusa vagas de outro profissional mesmo sem permissão para agendar", async () => {
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(ferramentas, "crm_feegow_consultar_vagas").handler(
      { inicio: "2099-03-21", fim: "2099-03-21", selecao },
      contexto,
    );
    expect(resposta).toMatchObject({ error: "feegow_profissional" });
    expect(fake.api.vagas).not.toHaveBeenCalled();
  });

  it("mantém a recusa de vagas de outro profissional com permissão para agendar", async () => {
    fake.conexao.mockResolvedValueOnce({ ...conexao, podeAgendar: true });
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(ferramentas, "crm_feegow_consultar_vagas").handler(
      { inicio: "2099-03-21", fim: "2099-03-21", selecao },
      contexto,
    );
    expect(resposta).toMatchObject({ error: "feegow_profissional" });
  });

  it("permite vagas do profissional autorizado", async () => {
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(ferramentas, "crm_feegow_consultar_vagas").handler(
      {
        inicio: "2099-03-21",
        fim: "2099-03-21",
        selecao: { ...selecao, profissional_id: 1 },
      },
      contexto,
    );
    expect(resposta).toMatchObject({ vagas: [{ data: "2099-03-21" }] });
  });

  it("não restringe vagas quando não há profissional autorizado", async () => {
    fake.conexao.mockResolvedValueOnce({
      ...conexao,
      agenda: { ...agenda, agente_profissional_id: undefined },
    });
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(ferramentas, "crm_feegow_consultar_vagas").handler(
      { inicio: "2099-03-21", fim: "2099-03-21", selecao },
      contexto,
    );
    expect(resposta).toMatchObject({ vagas: [{ data: "2099-03-21" }] });
  });

  it("recusa o calendário de outro profissional", async () => {
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(ferramentas, "crm_feegow_consultar_calendario").handler(
      { inicio: "2099-03-21", fim: "2099-03-25", selecao },
      contexto,
    );
    expect(resposta).toMatchObject({ error: "feegow_profissional" });
  });

  it("filtra profissionais disponíveis pelo autorizado", async () => {
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(
      ferramentas,
      "crm_feegow_consultar_profissionais_disponiveis",
    ).handler({ inicio: "2099-03-21", fim: "2099-03-25", especialidade_id: 10 }, contexto);
    expect(resposta).toEqual({ itens: [{ id: 1, nome: "Profissional A" }] });
  });

  it("mantém todos os profissionais disponíveis sem autorizado", async () => {
    fake.conexao.mockResolvedValueOnce({
      ...conexao,
      agenda: { ...agenda, agente_profissional_id: undefined },
    });
    const ferramentas = await carregarFerramentas();
    const resposta = await ferramenta(
      ferramentas,
      "crm_feegow_consultar_profissionais_disponiveis",
    ).handler({ inicio: "2099-03-21", fim: "2099-03-25", especialidade_id: 10 }, contexto);
    expect(resposta).toEqual({ itens: profissionais.map(({ id, nome }) => ({ id, nome })) });
  });

  it("filtra o catálogo de profissionais e preserva outras categorias", async () => {
    const ferramentas = await carregarFerramentas();
    const profissionaisResposta = await ferramenta(
      ferramentas,
      "crm_feegow_consultar_profissionais",
    ).handler({}, contexto);
    expect(profissionaisResposta).toMatchObject({ itens: [{ id: 1, nome: "Profissional A" }] });

    fake.api.catalogo.mockResolvedValueOnce([
      { id: 10, nome: "Pediatria", unidade_id: 1, valor_centavos: null, planos: [] },
    ]);
    const especialidadesResposta = await ferramenta(
      ferramentas,
      "crm_feegow_consultar_especialidades",
    ).handler({}, contexto);
    expect(especialidadesResposta).toMatchObject({ itens: [{ id: 10, nome: "Pediatria" }] });
  });
});
