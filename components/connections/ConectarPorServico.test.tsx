import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const post = vi.fn();
const erroNaTela = vi.fn();
const sucesso = vi.fn();
const aviso = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiClient: { post: (...a: unknown[]) => post(...a) } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: (e: unknown) => erroNaTela(e) }));
vi.mock("sonner", () => ({
  toast: { success: (t: string) => sucesso(t), warning: (t: string) => aviso(t), error: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { ConectarPorServico } from "./ConectarPorServico";

const CHAVE = "ec_live_chave-de-teste-0000000000000000";
const numero = (id: string, pronto = true) => ({ id, telefone: `+55 ${id}`, nome: "Loja", pronto, coexistencia: true });
const conectado = (registrado = true) => ({
  data: { displayName: "Loja", phoneNumber: "+5511", webhookRegistro: { registrado, erro: registrado ? null : "motivo" } },
});

function abrir() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConectarPorServico rotulo="Serviço X" urlDeCadastro="https://servico.exemplo/entrar" conectado={false} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
async function buscar(user: ReturnType<typeof userEvent.setup>, numeros: unknown[]) {
  post.mockResolvedValueOnce({ data: { numeros } });
  await user.type(screen.getByLabelText("Chave da sua conta no serviço"), CHAVE);
  await user.click(screen.getByTestId("btn-buscar-numeros"));
}

beforeEach(() => {
  for (const m of [post, erroNaTela, sucesso, aviso]) m.mockReset();
});

describe("ConectarPorServico", () => {
  it("busca, conecta o primeiro número pronto e apaga a chave da tela", async () => {
    const user = abrir();
    await buscar(user, [numero("1", false), numero("2")]);
    const botao = await screen.findByTestId("btn-conectar-pelo-servico");
    expect(screen.getByLabelText("Número")).toHaveValue("2");

    post.mockResolvedValueOnce(conectado());
    await user.click(botao);
    await waitFor(() => expect(sucesso).toHaveBeenCalled());
    expect(post.mock.calls[1]![1]).toEqual({ acao: "conectar", chave: CHAVE, numero: "2", substituir_entrega: false });
    expect(screen.getByLabelText("Chave da sua conta no serviço")).toHaveValue("");
    expect(screen.queryByLabelText("Número")).toBeNull();
  });

  it("número que entrega noutro sistema: mostra qual e só substitui no segundo clique", async () => {
    const user = abrir();
    await buscar(user, [numero("2")]);
    post.mockRejectedValueOnce(new ApiError(409, "state_conflict", { entrega_atual: "outro.exemplo.com" }, "r", "x"));
    await user.click(await screen.findByTestId("btn-conectar-pelo-servico"));
    expect(await screen.findByRole("alert")).toHaveTextContent("outro.exemplo.com");
    // É pergunta, não erro.
    expect(erroNaTela).not.toHaveBeenCalled();

    post.mockResolvedValueOnce(conectado());
    await user.click(screen.getByRole("button", { name: "Trazer as mensagens para cá" }));
    await waitFor(() => expect(sucesso).toHaveBeenCalled());
    expect(post.mock.calls[2]![1]).toMatchObject({ substituir_entrega: true });
  });

  it("conectou mas ainda não recebe: aviso, e não sucesso", async () => {
    const user = abrir();
    await buscar(user, [numero("2")]);
    post.mockResolvedValueOnce(conectado(false));
    await user.click(await screen.findByTestId("btn-conectar-pelo-servico"));
    await waitFor(() => expect(aviso).toHaveBeenCalled());
    expect(sucesso).not.toHaveBeenCalled();
  });

  it("nenhum número pronto: diz o que fazer e não oferece conectar", async () => {
    const user = abrir();
    await buscar(user, [numero("1", false)]);
    expect(await screen.findByTestId("sem-numero-pronto")).toBeInTheDocument();
    expect(screen.queryByTestId("btn-conectar-pelo-servico")).toBeNull();
  });

  it("mudar a chave descarta os números da conta anterior", async () => {
    const user = abrir();
    await buscar(user, [numero("2")]);
    await screen.findByLabelText("Número");
    await user.type(screen.getByLabelText("Chave da sua conta no serviço"), "x");
    expect(screen.queryByLabelText("Número")).toBeNull();
  });
});
