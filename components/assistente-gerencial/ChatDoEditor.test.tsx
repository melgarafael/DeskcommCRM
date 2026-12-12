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
  fireEvent.click(screen.getByRole("button", { name: "Assistente da automação" }));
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
