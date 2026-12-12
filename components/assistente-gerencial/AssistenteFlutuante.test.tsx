import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { AssistenteFlutuante } from "./AssistenteFlutuante";

vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (valor: string) => valor }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("mantém a janela nas telas e identifica a conversa de origem da resposta atrasada", async () => {
  const id = "44444444-4444-4444-8444-444444444444";
  window.history.replaceState(null, "", "/app/inbox?id=" + id);
  let responder!: (valor: unknown) => void;
  vi.mocked(apiClient.post).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        responder = resolve;
      }),
  );
  const janela = () => <AssistenteFlutuante organizacao="empresa" usuario="gestor" />;
  const tela = render(janela());
  const abrir = () =>
    fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
  abrir();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Foi entregue?" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  window.history.replaceState(null, "", "/app/agenda");
  tela.rerender(janela());
  responder({ data: { resposta: "Entrega registrada", fontes: ["atendimento_na_inbox"] } });
  await screen.findByText("Entrega registrada");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/app/inbox?id=" + id);
  fireEvent.click(screen.getByRole("button", { name: "Expandir" }));
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Abrir Assistente do CRM" })).toHaveFocus();
  abrir();
  vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { resposta: "Agenda", fontes: [] } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Como usar esta tela?" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
  expect(vi.mocked(apiClient.post).mock.calls[1]?.[1]).toMatchObject({
    caminho: "/app/agenda",
    conversa_id: null,
    mensagens: [{ role: "user", content: "Como usar esta tela?" }],
  });
  await screen.findByText("Agenda");
});

it("cancela o pedido em curso ao trocar a sessão e descarta as mensagens da empresa anterior", async () => {
  window.history.replaceState(null, "", "/app/contacts");
  vi.mocked(apiClient.post).mockImplementationOnce(() => new Promise(() => {}));
  const sessao = (org: string) => (
    <AssistenteFlutuante key={org} organizacao={org} usuario="gestor" />
  );
  const tela = render(sessao("empresa-a"));
  fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Contato anterior" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  const signal = vi.mocked(apiClient.post).mock.calls[0]?.[2]?.signal;
  tela.rerender(sessao("empresa-b"));
  expect(signal?.aborted).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(screen.getByRole("log")).toBeEmptyDOMElement();
});
