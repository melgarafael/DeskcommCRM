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
  const enviar = vi
    .mocked(apiClient.post)
    .mockResolvedValueOnce({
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
