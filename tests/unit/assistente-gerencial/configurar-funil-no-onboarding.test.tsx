import { renderToString } from "react-dom/server";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QuadroComAssistente } from "@/components/assistente-gerencial/AssistenteDoFunilInicial";
import { QuadroClient } from "@/app/onboarding/funil/_client";
import { PACOTE_PADRAO } from "@/lib/onboarding/pacotes-de-funil";

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  conferir: vi.fn(),
  post: vi.fn(),
  salvar: vi.fn(),
}));
vi.mock("@/app/actions/onboarding/montarQuadro", () => ({
  aplicarQuadro: mocks.salvar,
  pularQuadro: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: mocks.post, put: mocks.put } }));
vi.mock("@/app/actions/onboarding/conexaoDoFunil", () => ({
  prepararConexaoDoFunil: mocks.conferir,
}));
afterEach(cleanup);

it("abre o editor original sem carregar o compositor ou chamar a IA", () => {
  mocks.post.mockClear();
  render(
    <QuadroClient atual={null} sugestao={{ origem: "ia", proposta: PACOTE_PADRAO.proposta }} />,
  );
  expect(screen.getByRole("button", { name: "Usar este quadro" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Enviar mensagem" })).toBeNull();
  expect(mocks.post).not.toHaveBeenCalled();
});

it("pede o detalhe, mostra a proposta e salva o quadro revisado apenas na confirmação", async () => {
  const proposta = { ...PACOTE_PADRAO.proposta, nome: "Orçamentos" };
  mocks.post
    .mockResolvedValueOnce({ data: { pergunta: "Quando o orçamento está aprovado?" } })
    .mockResolvedValueOnce({ data: { quadro: proposta } });
  render(
    <QuadroComAssistente
      atual={null}
      sugestao={{ origem: "ia", proposta: PACOTE_PADRAO.proposta }}
      organizacaoDaAba="org-da-aba"
      usuarioDaAba="pessoa"
    />,
  );
  const campo = screen.getByRole("textbox", { name: /Descreva como/ });
  const pedir = (texto: string) => {
    fireEvent.change(campo, { target: { value: texto } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar mensagem" }));
  };
  pedir("Quero organizar meus orçamentos");
  await screen.findByText("Quando o orçamento está aprovado?");
  pedir("Quando o cliente assina");
  const nome = await screen.findByDisplayValue("Orçamentos");
  expect(mocks.post.mock.lastCall?.[1].mensagens).toHaveLength(3);
  expect(mocks.salvar).not.toHaveBeenCalled();
  fireEvent.change(nome, { target: { value: "Contratos" } });
  fireEvent.click(screen.getByRole("button", { name: "Usar este quadro" }));
  await waitFor(() => expect(mocks.salvar).toHaveBeenCalledTimes(1));
  const dados = mocks.salvar.mock.calls[0]![0] as FormData;
  expect(JSON.parse(String(dados.get("quadro")))).toEqual({ ...proposta, nome: "Contratos" });
  expect(dados.get("quadro_da_aba")).toBe("null");
  expect(dados.get("usuario_da_aba")).toBe("pessoa");
  expect(dados.get("organizacao_da_aba")).toBe("org-da-aba");
});

it("preserva o texto e o quadro depois de falha e impede segundo envio durante a consulta", async () => {
  let recusar!: (e: Error) => void;
  mocks.post.mockClear().mockReturnValueOnce(
    new Promise((_, reject) => {
      recusar = reject;
    }),
  );
  mocks.salvar.mockClear();
  render(
    <QuadroComAssistente
      atual={null}
      sugestao={{ origem: "ia", proposta: PACOTE_PADRAO.proposta }}
      organizacaoDaAba="org"
      usuarioDaAba="pessoa"
    />,
  );
  const campo = screen.getByRole("textbox", { name: /Descreva como/ });
  const nome = screen.getByDisplayValue(PACOTE_PADRAO.proposta.nome);
  fireEvent.change(nome, { target: { value: "Ajuste local" } });
  fireEvent.change(campo, { target: { value: "Ajude com os pedidos" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar mensagem" }));
  expect(screen.getByRole("button", { name: "Usar este quadro" })).toBeDisabled();
  expect(nome).toBeDisabled();
  fireEvent.submit(campo.closest("form")!);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  recusar(new Error("Falha interna do transporte"));
  expect((await screen.findByRole("alert")).textContent).toBe("A consulta falhou.");
  expect(nome).toHaveValue("Ajuste local");
  expect(campo).toHaveValue("Ajude com os pedidos");
  expect(screen.getByRole("button", { name: "Usar este quadro" })).toBeEnabled();
  expect(mocks.salvar).not.toHaveBeenCalled();
});

it("só libera a edição assistida quando o navegador pode registrar o pedido", () => {
  const tela = (
    <QuadroComAssistente
      atual={null}
      sugestao={{ origem: "ia", proposta: PACOTE_PADRAO.proposta }}
      organizacaoDaAba="org"
      usuarioDaAba="pessoa"
    />
  );
  const html = renderToString(tela);
  const inicial = new DOMParser().parseFromString(html, "text/html");
  expect(inicial.querySelector("textarea")?.matches(":disabled")).toBe(true);
  render(tela);
  expect(screen.getByRole("textbox", { name: /Descreva como/ })).toBeEnabled();
});

it("sem provedor preserva a revisão manual e só abre o chat após reler a escolha da empresa", async () => {
  const conexao = {
    estado: "configurar" as const,
    assinatura: false,
    pendente: false,
    recusada: false,
    semModelo: false,
    opcoes: [{ id: "id-1", nome: "Loja", provider: "openai", modelo: "gpt-4o" }],
  };
  render(
    <QuadroComAssistente
      conexao={conexao}
      atual={null}
      sugestao={{ origem: "ia", proposta: PACOTE_PADRAO.proposta }}
      organizacaoDaAba="org"
      usuarioDaAba="pessoa"
    />,
  );
  const nome = screen.getByDisplayValue(PACOTE_PADRAO.proposta.nome);
  fireEvent.change(nome, { target: { value: "Minha revisão" } });
  expect(screen.queryByRole("button", { name: "Enviar mensagem" })).toBeNull();
  expect(screen.queryByText("Conectar ChatGPT")).toBeNull();
  fireEvent.click(screen.getByText("Continuar manualmente"));
  expect(nome).toHaveFocus();
  expect(mocks.put).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Configurar a IA"));
  mocks.conferir.mockResolvedValueOnce(conexao).mockResolvedValueOnce({ estado: "pronta" });
  fireEvent.click(screen.getByText("Usar no assistente"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Não consegui confirmar/);
  expect(mocks.put).toHaveBeenCalledWith("/api/v1/ai/providers", {
    purpose: "gerencial_chat",
    provider: "openai",
    credential_id: "id-1",
    model_id: "gpt-4o",
    is_enabled: true,
  });
  expect(screen.queryByRole("button", { name: "Enviar mensagem" })).toBeNull();
  fireEvent.click(screen.getByText("Conferir conexão"));
  expect(await screen.findByRole("button", { name: "Enviar mensagem" })).toBeInTheDocument();
  expect(nome).toHaveValue("Minha revisão");
});
