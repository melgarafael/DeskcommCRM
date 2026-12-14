import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";
import { criarAgendamentoSchema } from "@/lib/agendamento-mensagem/schema";
import { MensagensAgendadasBotao } from "./MensagensAgendadas";

/**
 * O ANEXO NA TELA DA MENSAGEM AGENDADA (#5980).
 *
 * O caminho que este arquivo prova: o arquivo sobe pela rota de mídia da CONVERSA
 * (`/api/v1/conversations/{id}/media`, a mesma do Inbox), a tela guarda o
 * descritor que ela devolve e o agendamento nasce com `media_storage_path` — com
 * a legenda vazia, que é o caso em que o texto deixa de ser obrigatório.
 *
 * O que ele NÃO prova: que o envio usa esse caminho. Isso é o
 * `lib/agendamento-mensagem/envio.test.ts`, no handler de verdade.
 */
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const now = new Date("2030-01-10T10:00:00Z");

const CONVERSA = "3f1c9b7e-0000-4000-8000-000000000001";
const DESCRITOR = {
  storage_path: `11111111-1111-4111-8111-111111111111/${CONVERSA}/out-1.pdf`,
  media_filename: "orcamento.pdf",
  media_mime: "application/pdf",
  media_size_bytes: 2048,
  kind: "document",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  vi.mocked(apiClient.post).mockResolvedValue({ data: { id: "novo" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ data: DESCRITOR }) }) as unknown as Response),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function abrirFormulario() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MensagensAgendadasBotao conversationId={CONVERSA} aberto onAbertoChange={vi.fn()} />
    </QueryClientProvider>,
  );
}

it("sobe o arquivo pela rota de mídia da conversa e agenda só o anexo, sem legenda", async () => {
  abrirFormulario();
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));

  const arquivo = new File(["%PDF-1.4"], "orcamento.pdf", { type: "application/pdf" });
  fireEvent.change(screen.getByLabelText("Enviar um arquivo do computador"), {
    target: { files: [arquivo] },
  });

  expect(await screen.findByTestId("ag-anexo-nome")).toHaveTextContent("orcamento.pdf");
  expect(vi.mocked(fetch).mock.calls[0]![0]).toBe(`/api/v1/conversations/${CONVERSA}/media`);

  // A legenda fica VAZIA de propósito: o anexo é o conteúdo.
  fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2030-01-11" } });
  fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Criar" }));

  await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(1));
  const corpo = criarAgendamentoSchema.parse(vi.mocked(apiClient.post).mock.calls[0]![1]);
  expect(corpo).toMatchObject({
    body: "",
    media_storage_path: `11111111-1111-4111-8111-111111111111/${CONVERSA}/out-1.pdf`,
    media_filename: "orcamento.pdf",
    media_mime: "application/pdf",
    media_size_bytes: 2048,
    conversation_id: CONVERSA,
  });
});

it("não deixa criar sem texto e sem anexo", async () => {
  abrirFormulario();
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));
  fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2030-01-11" } });
  fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Criar" }));

  // O aviso sai por toast (fora desta árvore); o que a tela garante é que NADA sobe.
  await waitFor(() => expect(apiClient.post).not.toHaveBeenCalled());
});

it("remover o anexo devolve o texto como o único conteúdo exigido", async () => {
  abrirFormulario();
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));
  fireEvent.change(screen.getByLabelText("Enviar um arquivo do computador"), {
    target: { files: [new File(["x"], "boleto.pdf", { type: "application/pdf" })] },
  });
  expect(await screen.findByTestId("ag-anexo-nome")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Remover o anexo" }));
  expect(screen.queryByTestId("ag-anexo-nome")).not.toBeInTheDocument();

  fireEvent.change(screen.getByLabelText("Data"), { target: { value: "2030-01-11" } });
  fireEvent.change(screen.getByLabelText("Hora"), { target: { value: "09:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Criar" }));

  // O aviso sai por toast (fora desta árvore); o que a tela garante é que NADA sobe.
  await waitFor(() => expect(apiClient.post).not.toHaveBeenCalled());
});
