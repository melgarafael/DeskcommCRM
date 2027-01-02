import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import { apiClient } from "@/lib/api/client";
import { traduzir } from "@/lib/i18n/dicionario";
import { MensagensAgendadasBotao } from "./MensagensAgendadas";

/**
 * O MODO DE TESTE NA TELA DE AGENDAR (#6926): o aviso aparece antes de criar, e a
 * falha deixa de mostrar o código cru `envio_recusado`.
 */
const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const FRASE_DA_RECUSA = "o envio foi recusado; veja o motivo na mensagem, dentro da conversa";
const linha = {
  id: "ag-1", title: null, body: "Oi", scheduled_at: "2030-01-10T14:00:00.000Z", status: "agendada",
  mensagem: null, motivo: null, se_desconectado: "esperar", recorrencia: "nenhuma",
};

afterEach(() => {
  papel.atual = "admin";
  vi.clearAllMocks();
});

function abrir(o: { barrada?: boolean | "erro"; lista?: object[]; ocorrencias?: object[] }) {
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (url.includes("/modo-de-teste")) {
      if (o.barrada === "erro") throw new Error("500");
      return { data: { sera_barrada: o.barrada ?? false } };
    }
    return { data: url.includes("/ocorrencias") ? (o.ocorrencias ?? []) : (o.lista ?? []) };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MensagensAgendadasBotao conversationId="conversa-1" aberto onAbertoChange={vi.fn()} />
    </QueryClientProvider>,
  );
}
const consultouOModo = () =>
  vi.mocked(apiClient.get).mock.calls.filter(([url]) => url === "/api/v1/mensagens-agendadas/modo-de-teste?conversation_id=conversa-1").length;

describe("aviso ao agendar", () => {
  it("contato que a trava vai barrar: avisa no formulário, com o caminho, e não impede de criar", async () => {
    abrir({ barrada: true });
    expect(consultouOModo()).toBe(0);
    fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));
    const aviso = await screen.findByTestId("agendada-modo-de-teste");
    expect(aviso).toHaveTextContent("Este número está em modo de teste");
    expect(aviso).toHaveTextContent("a mensagem agendada não vai sair");
    expect(screen.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute("href", "/app/connections");
    expect(screen.getByRole("button", { name: "Criar" })).toBeEnabled();
  });

  it.each(["agent", "manager"])("%s lê que é o administrador quem libera, sem o link", async (quem) => {
    papel.atual = quem;
    abrir({ barrada: true });
    fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));
    const aviso = await screen.findByTestId("agendada-modo-de-teste");
    expect(aviso).toHaveTextContent("um administrador abre Conexões");
    expect(screen.queryByRole("link", { name: "Abrir Conexões" })).toBeNull();
  });

  it("vale também ao editar uma agendada que já existe", async () => {
    abrir({ barrada: true, lista: [linha] });
    fireEvent.click(await screen.findByRole("button", { name: "Editar agendamento" }));
    expect(await screen.findByTestId("agendada-modo-de-teste")).toBeInTheDocument();
  });

  it.each([["contato que recebe", false], ["consulta que falhou", "erro"]] as const)("%s: sem aviso", async (_n, barrada) => {
    abrir({ barrada });
    fireEvent.click(await screen.findByRole("button", { name: "Adicionar" }));
    await waitFor(() => expect(consultouOModo()).toBeGreaterThan(0));
    await vi.mocked(apiClient.get).mock.results.at(-1)!.value.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("agendada-modo-de-teste")).toBeNull();
  });
});

describe("envio_recusado no Relatório", () => {
  it.each([
    ["envio único", { lista: [{ ...linha, status: "falhou", motivo: "envio_recusado" }] }],
    ["ocorrência de série", { ocorrencias: [{ id: "o1", prevista_para: linha.scheduled_at, status: "falhou", motivo: "envio_recusado", mensagem: null, agendamento: { title: null, body: "Oi", recorrencia: "diaria" } }] }],
  ])("%s: mostra a frase, sem o código e sem culpar o modo de teste", async (_n, dados) => {
    abrir(dados);
    fireEvent.click(await screen.findByRole("button", { name: "Relatório" }));
    const texto = await screen.findByText(new RegExp(FRASE_DA_RECUSA));
    expect(texto).not.toHaveTextContent("modo de teste");
    expect(screen.queryByText(/envio_recusado/)).toBeNull();
  });

  it("a frase existe em espanhol", () => {
    expect(traduzir(FRASE_DA_RECUSA, "es")).not.toBe(FRASE_DA_RECUSA);
  });
});

describe("janela_fechada no Relatório (#7583)", () => {
  const FRASE = "o cliente não escreveu nas últimas 24 horas; fora desse prazo, só um modelo aprovado pode sair";

  it("mostra o motivo em frase, sem o código", async () => {
    abrir({ lista: [{ ...linha, status: "falhou", motivo: "janela_fechada" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Relatório" }));
    expect(await screen.findByText(new RegExp(FRASE))).toBeInTheDocument();
    expect(screen.queryByText(/janela_fechada/)).toBeNull();
  });

  it("a frase existe em espanhol", () => {
    expect(traduzir(FRASE, "es")).not.toBe(FRASE);
  });
});
