import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QuadroComAssistente } from "@/components/assistente-gerencial/AssistenteDoFunilInicial";
import { QuadroClient } from "@/app/onboarding/funil/_client";
import { PACOTE_PADRAO } from "@/lib/onboarding/pacotes-de-funil";

const mocks = vi.hoisted(() => ({ post: vi.fn(), salvar: vi.fn() }));
vi.mock("@/app/actions/onboarding/montarQuadro", () => ({
  aplicarQuadro: mocks.salvar,
  pularQuadro: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: mocks.post } }));
vi.mock("@/components/assistente-gerencial/AssistenteComposer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useEscolhaDoAssistente: () => ({
    escolha: { provider: "teste", model: "teste" },
    ativos: new Set(),
    provedores: [],
    modelos: [],
    model: "",
    provider: "",
  }),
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
      podeUsarAssistente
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
  expect(dados.get("organizacao_da_aba")).toBe("org-da-aba");
});
