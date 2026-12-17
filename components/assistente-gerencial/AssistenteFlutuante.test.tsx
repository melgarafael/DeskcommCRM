import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { AssistenteFlutuante } from "./AssistenteFlutuante";
import { VagaDoAssistente } from "./VagaDoAssistente";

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

// Abaixo de `md` a conversa aberta é a camada `z-[45]` do Inbox e cobre o botão
// flutuante (`z-40`). A entrada ali é a vaga na barra da conversa do celular:
// sem ela, de 320 a 767 px, não há como perguntar sobre a conversa aberta.
it("no celular, a barra da conversa oferece a entrada e o pedido sai com a conversa", async () => {
  const id = "55555555-5555-4555-8555-555555555555";
  window.history.replaceState(null, "", "/app/inbox?id=" + id);
  vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { resposta: "Sem recibo", fontes: [] } });
  render(
    <>
      <div data-testid="barra-do-celular" className="md:hidden">
        <VagaDoAssistente />
      </div>
      <AssistenteFlutuante organizacao="empresa" usuario="gestor" />
    </>,
  );
  const entrada = within(screen.getByTestId("barra-do-celular")).getByRole("button", {
    name: "Perguntar ao Assistente sobre esta conversa",
  });
  fireEvent.click(entrada);
  expect(entrada).toHaveAttribute("aria-expanded", "true");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Por que não chegou?" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await screen.findByText("Sem recibo");
  expect(vi.mocked(apiClient.post).mock.calls[0]?.[1]).toMatchObject({
    caminho: "/app/inbox",
    conversa_id: id,
  });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  expect(entrada).toHaveFocus();
});

it("o Inbox põe a vaga na barra do celular, que existe com a conversa escolhida", () => {
  const fonte = readFileSync("components/inbox/InboxLayout.tsx", "utf8");
  const barra = fonte.match(
    /\{selectedId && \(\s*<div className="[^"]*\bmd:hidden\b[^"]*">([\s\S]*?)\n {8}\)\}/,
  );
  expect(barra?.[1]).toContain("<VagaDoAssistente />");
  expect(fonte).toContain("max-md:fixed max-md:inset-x-0 max-md:z-[45]");
});
