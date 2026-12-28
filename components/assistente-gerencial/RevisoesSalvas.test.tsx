import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it, vi, expect, afterEach } from "vitest";
import { apiClient } from "@/lib/api/client";
import { RevisoesSalvas } from "./RevisoesSalvas";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
const org = crypto.randomUUID(),
  usuario = crypto.randomUUID(),
  id = crypto.randomUUID();
const abrir = vi.fn();
const item = {
  id,
  inicio: "2026-12-20T12:00:00Z",
  salvos: 1,
  total: 4,
  incerto: true,
  encerrado: false,
  concluido: false,
};
async function listar() {
  vi.mocked(apiClient.get).mockResolvedValueOnce({ data: [item] });
  render(<RevisoesSalvas organizacao={org} usuario={usuario} abrir={abrir} />);
  fireEvent.click(screen.getByRole("button", { name: "Revisões salvas" }));
  await screen.findByText(/Resultado pendente/);
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("abre só a revisão escolhida e preserva a exigência de conferir uma resposta perdida", async () => {
  await listar();
  const revisao = { plano: { dados: { id, org, usuario } }, incerto: true };
  vi.mocked(apiClient.post).mockResolvedValueOnce({ data: revisao });
  fireEvent.click(screen.getByRole("button", { name: "Retomar revisão" }));
  await waitFor(() => expect(abrir).toHaveBeenCalledWith(revisao));
  expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
    "/api/v1/assistente-gerencial/revisoes",
    { acao: "retomar", id },
    expect.objectContaining({
      headers: { "X-Assistente-Empresa": org, "X-Assistente-Pessoa": usuario },
    }),
  );
});
it("recusa carregar o plano de outra sessão", async () => {
  await listar();
  vi.mocked(apiClient.post).mockResolvedValueOnce({
    data: { plano: { dados: { id, org, usuario: crypto.randomUUID() } } },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retomar revisão" }));
  await screen.findByRole("alert");
  expect(abrir).not.toHaveBeenCalled();
});
it("encerrar atualiza a lista sem abrir nem executar o plano", async () => {
  await listar();
  vi.mocked(apiClient.get).mockResolvedValueOnce({ data: [{ ...item, encerrado: true }] });
  fireEvent.click(screen.getByRole("button", { name: "Encerrar revisão" }));
  await screen.findByText("Revisão encerrada");
  expect(screen.queryByRole("button", { name: "Retomar revisão" })).toBeNull();
  expect(abrir).not.toHaveBeenCalled();
  expect(apiClient.post).toHaveBeenCalledOnce();
});

it("distingue revisões do mesmo pedido sem pedir seus dados antes da escolha", async () => {
  const segundo = crypto.randomUUID();
  vi.mocked(apiClient.get).mockResolvedValueOnce({
    data: [
      { ...item, parte: 1, partes: 2 },
      { ...item, id: segundo, parte: 2, partes: 2 },
    ],
  });
  render(<RevisoesSalvas organizacao={org} usuario={usuario} abrir={abrir} />);
  fireEvent.click(screen.getByRole("button", { name: "Revisões salvas" }));
  await screen.findByText("Revisão deste pedido · 1/2");
  expect(screen.getByText("Revisão deste pedido · 2/2")).toBeTruthy();
  expect(apiClient.post).not.toHaveBeenCalled();
});
