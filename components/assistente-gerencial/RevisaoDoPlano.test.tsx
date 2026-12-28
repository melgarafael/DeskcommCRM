import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { it, vi, expect, afterEach } from "vitest";
import { ApiError } from "@/lib/api/types";
import { apiClient } from "@/lib/api/client";
import type { Plano } from "@/lib/assistente-gerencial/plano";
import { RevisaoDoPlano, type Revisao } from "./RevisaoDoPlano";

vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const versao = "2099-01-01T00:00:00Z";
const ids = [crypto.randomUUID(), crypto.randomUUID()];
const dados: Plano["dados"] = {
  org: crypto.randomUUID(),
  usuario: crypto.randomUUID(),
  id: crypto.randomUUID(),
  vence: versao,
  publico: { por: "nomes", nomes: ["Ana", "Bia"] },
  fuso: "UTC",
  conferidos: [],
  passos: ["Ana", "Bia"].map((nome) => ({
    tipo: "tarefa",
    contato: { id: crypto.randomUUID(), nome, versao },
    titulo: "Revisar",
    prazo: versao,
    negocio: null,
  })),
};
function plano(n = 0): Plano {
  return {
    dados: { ...dados, conferidos: ids.slice(0, n).map((id) => ({ id, versao })) },
    assinatura: String(n).repeat(64),
  };
}
function Janela({ ativa = true, contexto = "a" }: { ativa?: boolean; contexto?: string }) {
  const [revisao, atualizar] = useState<Revisao>({ plano: plano() });
  return (
    <RevisaoDoPlano revisao={revisao} atualizar={atualizar} ativa={ativa} contexto={contexto} />
  );
}
const post = vi.mocked(apiClient.post);
const clicar = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => {
  cleanup();
  post.mockReset();
});
it("confirma só o passo escolhido e envia o progresso assinado no seguinte", async () => {
  render(<Janela />);
  post.mockResolvedValueOnce({ data: plano(1) }).mockResolvedValueOnce({ data: plano(2) });
  clicar("Confirmar só este passo");
  await screen.findByRole("button", { name: "Confirmar restantes" });
  expect(post).toHaveBeenCalledTimes(1);
  clicar("Confirmar restantes");
  await screen.findByText(/2\/2/);
  expect(post.mock.calls[1]?.[1]).toEqual({ plano: plano(1), acao: "confirmar" });
  expect(screen.getAllByRole("link")).toHaveLength(2);
});
it("depois de perder a resposta só consulta, sem retomar a fila automaticamente", async () => {
  render(<Janela />);
  post.mockRejectedValueOnce(Error("sem rede")).mockResolvedValueOnce({ data: plano(1) });
  clicar("Confirmar plano");
  await screen.findByRole("alert");
  expect(screen.queryByText("Confirmar plano")).toBeNull();
  clicar("Conferir sem repetir");
  await screen.findByText("Confirmar restantes");
  expect(post.mock.calls.map((c) => c[1])).toEqual([
    { plano: plano(), acao: "confirmar" },
    { plano: plano(), acao: "conferir" },
  ]);
  post.mockResolvedValueOnce({ data: { encerrado: true } });
  clicar("Encerrar revisão");
  await screen.findByText(/Revisão encerrada/);
  expect(post).toHaveBeenLastCalledWith(
    "/api/v1/assistente-gerencial/revisoes",
    { id: dados.id, acao: "encerrar" },
    expect.any(Object),
  );
  expect(screen.queryByText("Confirmar restantes")).toBeNull();
  expect(screen.getByRole("link")).toBeTruthy();
});
it.each(["modo", "tela", "janela", "parada"])(
  "interrompe após o passo em curso ao mudar %s",
  async (motivo) => {
    const tela = render(<Janela />);
    let concluir!: () => void;
    post.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          concluir = () => resolve({ data: plano(1) });
        }),
    );
    const botao = screen.getByRole("button", { name: "Confirmar plano" });
    act(() => {
      fireEvent.click(botao);
      fireEvent.click(botao);
    });
    if (motivo === "modo") tela.rerender(<Janela ativa={false} />);
    if (motivo === "tela") tela.rerender(<Janela contexto="b" />);
    if (motivo === "janela") tela.unmount();
    if (motivo === "parada") clicar("Parar após este passo");
    await act(async () => concluir());
    expect(post).toHaveBeenCalledTimes(1);
    if (motivo === "modo") expect(screen.queryByRole("button")).toBeNull();
  },
);

it.each([403, 409])(
  "encerra a sequência em caso de recusa %i e mantém o passo conferido",
  async (status) => {
    render(<Janela />);
    post
      .mockResolvedValueOnce({ data: plano(1) })
      .mockRejectedValueOnce(
        new ApiError(status, "conflict", undefined, "req", "Peça outra revisão."),
      );
    clicar("Confirmar plano");
    expect((await screen.findByRole("alert")).textContent).toBe("Peça outra revisão.");
    expect(screen.getByRole("link")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Resultado pendente/)).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  },
);
it("em falha do servidor oferece somente a consulta ou o encerramento", async () => {
  render(<Janela />);
  post.mockRejectedValueOnce(new ApiError(500, "internal_error", undefined, "req"));
  clicar("Confirmar plano");
  await screen.findByText("Conferir sem repetir");
  expect(screen.queryByText("Confirmar plano")).toBeNull();
  expect(screen.queryByText("Confirmar só este passo")).toBeNull();
});

it("uma conferência recusada após perder a resposta conserva o aviso e encerra sem repetir", async () => {
  render(<Janela />);
  const aviso =
    "Os dados mudaram. Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido.";
  post
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new ApiError(409, "conflict", undefined, "req", aviso));
  clicar("Confirmar plano");
  expect((await screen.findByRole("alert")).textContent).toMatch(/pode ter sido gravado/);
  clicar("Conferir sem repetir");
  await screen.findByText(aviso);
  expect(post.mock.calls.map(([, corpo]) => corpo)).toEqual([
    { plano: plano(), acao: "confirmar" },
    { plano: plano(), acao: "conferir" },
  ]);
  expect(screen.queryByRole("button")).toBeNull();
});

it("mantém o aviso de possível gravação se a pessoa perder acesso antes de conferir", async () => {
  render(<Janela />);
  post
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new ApiError(403, "forbidden_role", undefined, "req", "Acesso negado."));
  clicar("Confirmar plano");
  await screen.findByRole("button", { name: "Conferir sem repetir" });
  clicar("Conferir sem repetir");
  await screen.findByText(/Acesso negado.*pode ter sido gravado/);
  expect(screen.queryByRole("button")).toBeNull();
  expect(post).toHaveBeenCalledTimes(2);
});

it("mostra o destinatário e exige um novo clique antes da próxima operação do catálogo", async () => {
  const p: Plano = {
    ...plano(),
    dados: {
      ...dados,
      catalogo: { publico: null },
      publico: null,
      passos: ["Ana", "Bia"].map((nome) => ({
        tipo: "catalogo",
        acao: {
          tipo: "ficha",
          id: crypto.randomUUID(),
          nome,
          email: null,
          telefone: null,
          versao: null,
        },
      })),
    },
  };
  const atualizar = vi.fn();
  const enviar = vi.mocked(apiClient.post).mockResolvedValueOnce({
    data: { ...p, dados: { ...p.dados, conferidos: [{ id: ids[0], versao }] } },
  });
  render(<RevisaoDoPlano revisao={{ plano: p }} ativa contexto="teste" atualizar={atualizar} />);
  expect(screen.getByText(/Cadastrar contato.*Ana/)).toBeTruthy();
  expect(screen.getByText(/Cadastrar contato.*Bia/)).toBeTruthy();
  expect(enviar).not.toHaveBeenCalled();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Confirmar este passo" })),
  );
  expect(enviar).toHaveBeenCalledTimes(1);
  expect(enviar).toHaveBeenCalledWith(
    "/api/v1/assistente-gerencial/plano",
    { plano: p, acao: "confirmar" },
    expect.any(Object),
  );
});

it("não mostra avisos de publicação ou canais quando só se cria o funil", () => {
  const revisao = plano();
  revisao.dados.dependencias = { canal: false, credencial: false };
  revisao.dados.passos = [
    {
      tipo: "implantacao",
      modo: "criar",
      id: crypto.randomUUID(),
      anterior: null,
      fluxo_id: null,
      materiais: [],
      destino: null,
      etapas: [],
      conteudo: { recurso: "funil", nome: "Ateliê", etapas_abertas: ["Medidas"] },
    },
  ];
  render(
    <RevisaoDoPlano revisao={{ plano: revisao }} atualizar={vi.fn()} ativa contexto="teste" />,
  );
  expect(screen.getByText(/Ateliê/)).toBeTruthy();
  expect(
    screen.queryByText(/Antes de publicar|Nenhum canal|Nenhuma credencial|Automações novas/),
  ).toBeNull();
});

it("mostra o filtro futuro antes de aceitar a primeira parte", () => {
  const revisao = plano();
  revisao.dados.jornada = {
    objetivo: "Organizar inscrições",
    partes: [
      { via: "operacao", resultado: "Lembrar da reunião" },
      {
        via: "operacao",
        resultado: "Abrir matrículas",
        filtro: { etiqueta: "Bolsa-Integral", dia_do_cadastro: "2026-12-20" },
      },
    ],
    anterior: null,
    indice: 0,
  };
  render(
    <RevisaoDoPlano revisao={{ plano: revisao }} atualizar={vi.fn()} ativa contexto="teste" />,
  );
  expect(screen.getByText(/Bolsa-Integral/).textContent).toContain("2026-12-20");
  expect(post).not.toHaveBeenCalled();
});

it("interrompe a sequência autorizada se o recibo contém um aviso", async () => {
  const um = plano(1);
  um.dados.conferidos[0]!.avisos = ["Confira o resultado"];
  post.mockResolvedValueOnce({ data: um });
  render(<Janela />);
  clicar("Confirmar plano");
  await screen.findByText("Confira o resultado");
  expect(post).toHaveBeenCalledTimes(1);
});
it.each([
  ["conferido", "Conferi os resultados"],
  ["pendente", "Ainda há outra revisão"],
  ["rever", "Há um resultado"],
] as const)("mostra o saldo do pedido %s", (saldo, rotulo) => {
  render(
    <RevisaoDoPlano revisao={{ plano: plano(2), saldo }} atualizar={vi.fn()} ativa contexto="a" />,
  );
  expect(screen.getByText(new RegExp(rotulo))).toBeTruthy();
  expect(post).not.toHaveBeenCalled();
});

it("anexa as revisões relacionadas à primeira confirmação, nunca à conferência de resultado incerto", async () => {
  const outrosIds = [dados.id, crypto.randomUUID()];
  const grupo = (id: string) => ({
    ...plano(),
    dados: { ...dados, id, catalogo: { publico: null }, revisoes_do_pedido: outrosIds },
  });
  const primeira = grupo(dados.id),
    segunda = grupo(outrosIds[1]!);
  function Pedido() {
    const [revisao, atualizar] = useState<Revisao>({ plano: primeira });
    return (
      <RevisaoDoPlano
        ativa
        contexto="a"
        revisao={revisao}
        relacionadas={[{ plano: segunda }]}
        atualizar={atualizar}
      />
    );
  }
  render(<Pedido />);
  expect(screen.getByText(/as outras revisões ficam salvas/)).toBeTruthy();
  post.mockRejectedValueOnce(Error("sem rede")).mockResolvedValueOnce({ data: plano(1) });
  clicar("Confirmar plano");
  await screen.findByRole("alert");
  clicar("Conferir sem repetir");
  await screen.findByText("Passos conferidos · 1/2");
  expect(post.mock.calls.map((call) => call[1])).toEqual([
    { plano: primeira, acao: "confirmar", outras: [segunda] },
    { plano: primeira, acao: "conferir" },
  ]);
});

it("avisa quando o conjunto ultrapassa o teto em bytes e envia só o plano escolhido", async () => {
  const id = crypto.randomUUID(),
    comum = { ...dados, catalogo: { publico: null }, revisoes_do_pedido: [dados.id, id] };
  const primeira = { ...plano(), dados: comum };
  const outra = {
    ...plano(),
    dados: {
      ...comum,
      id,
      passos: Array.from({ length: 12 }, () => ({ ...dados.passos[0]!, titulo: "á".repeat(2600) })),
    },
  };
  const atualizar = vi.fn();
  render(
    <RevisaoDoPlano
      ativa
      contexto="a"
      revisao={{ plano: primeira }}
      relacionadas={[{ plano: outra }]}
      atualizar={atualizar}
    />,
  );
  expect(screen.getByText(/Cada revisão será salva separadamente/)).toBeTruthy();
  post.mockResolvedValueOnce({ data: plano(1) });
  await act(async () => {
    clicar("Confirmar plano");
  });
  expect(post.mock.calls[0]?.[1]).toEqual({ plano: primeira, acao: "confirmar" });
});
