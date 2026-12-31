import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { ChatDoEditor } from "./ChatDoEditor";

vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), get: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const sessao = { organizacao: "org", usuario: "operador" };
const antes = { nome: "Original" };
const depois = { nome: "Triagem" };
const aplicar = vi.fn();
function painel(rascunho: typeof antes) {
  return (
    <ChatDoEditor
      sessao={sessao}
      id={null}
      superficie="automation"
      rascunho={rascunho}
      aplicar={aplicar}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.post).mockResolvedValue({
    data: {
      resposta: "Proposta de nome",
      edicao: { descricao: "Renomear", rascunho: depois },
      expires_at: null,
    },
  });
});
afterEach(cleanup);

async function pedir() {
  fireEvent.click(screen.getByRole("button", { name: /^Assistente da automação: / }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Renomeie a regra" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  return screen.findByRole("button", { name: "Aplicar ao rascunho" });
}

it("mantém a proposta separada e desfaz somente a edição aplicada", async () => {
  const tela = render(painel(antes));
  const proposta = await pedir();
  expect(aplicar).not.toHaveBeenCalled();
  fireEvent.click(proposta);
  expect(aplicar).toHaveBeenLastCalledWith(depois);
  tela.rerender(painel(depois));
  fireEvent.click(screen.getByRole("button", { name: "Desfazer última alteração da IA" }));
  expect(aplicar).toHaveBeenLastCalledWith(antes);
  expect(apiClient.post).toHaveBeenCalledTimes(1);
});

it("preserva a edição manual feita entre a resposta e a revisão", async () => {
  const tela = render(painel(antes));
  const proposta = await pedir();
  tela.rerender(painel({ nome: "Meu ajuste manual" }));
  fireEvent.click(proposta);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("O rascunho mudou"));
  expect(aplicar).not.toHaveBeenCalled();
});

it("move a conversa para a janela, encaixa e recolhe sem perder o texto digitado", () => {
  render(painel(antes));
  const abrir = () =>
    fireEvent.click(screen.getByRole("button", { name: /^Assistente da automação: / }));
  abrir();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Meu pedido" } });
  fireEvent.click(screen.getByRole("button", { name: "Abrir assistente em janela flutuante" }));
  expect(screen.getByRole("dialog", { name: "Assistente da automação" })).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("Meu pedido");
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Recolher conversa" }));
  abrir();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.getByRole("textbox")).toHaveValue("Meu pedido");
  fireEvent.click(screen.getByRole("button", { name: "Trazer conversa para a página" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Recolher conversa" }));
  expect(screen.getByRole("button", { name: /^Assistente da automação: / })).toHaveTextContent(
    "Meu pedido",
  );
  abrir();
  expect(screen.getByRole("textbox")).toHaveValue("Meu pedido");
  expect(apiClient.get).not.toHaveBeenCalled();
  expect(apiClient.post).not.toHaveBeenCalled();
});

it("a barra recolhida tem no nome acessível o texto que mostra (WCAG 2.5.3)", () => {
  render(painel(antes));
  const barra = screen.getByRole("button", { name: /^Assistente da automação: / });
  const visivel = barra.textContent ?? "";
  expect(visivel).toBe("Pergunte ou peça alterações na automação...");
  expect(barra).toHaveAccessibleName(`Assistente da automação: ${visivel}`);
  fireEvent.click(barra);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Meu pedido" } });
  fireEvent.click(screen.getByRole("button", { name: "Recolher conversa" }));
  expect(screen.getByRole("button", { name: /^Assistente da automação: / })).toHaveAccessibleName(
    "Assistente da automação: Meu pedido",
  );
});

// O jsdom não avalia container query: a régua de largura (título com largura
// >0, botões dentro da caixa a 1024px) é a prova de tela. Aqui fica a guarda
// do contrato: o texto dos botões some pela largura da CAIXA (@container),
// não da janela, e o nome acessível de cada um carrega o texto que some.
it("o cabeçalho da conversa encolhe pela caixa e não perde o nome dos botões", () => {
  render(painel(antes));
  fireEvent.click(screen.getByRole("button", { name: /^Assistente da automação: / }));
  const conversa = screen.getByRole("region", { name: "Assistente da automação" });
  expect(conversa.querySelector(".\\@container")).not.toBeNull();
  for (const nome of ["Abrir assistente em janela flutuante", "Recolher conversa"]) {
    const botao = screen.getByRole("button", { name: nome });
    const rotulo = botao.querySelector("span");
    expect(rotulo?.className).toMatch(/(^| )hidden( |$)/);
    expect(rotulo?.className).toContain("@min-[18rem]:inline");
    expect(nome.toLowerCase()).toContain((rotulo?.textContent ?? "").toLowerCase());
  }
  const titulo = screen.getByText("Assistente da automação", { selector: "span" });
  expect(titulo.className).toContain("truncate");
  expect(titulo.className).toContain("min-w-0");
});
