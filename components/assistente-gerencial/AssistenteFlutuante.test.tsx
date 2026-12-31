import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/client";
import { pedidoEmMaos } from "@/components/trabalhadores/pedidoEmMaos";
import { AssistenteFlutuante } from "./AssistenteFlutuante";
import { VagaDoAssistente } from "./VagaDoAssistente";

vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (valor: string) => valor }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => ({ activeOrg: null }) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: vi.fn(), get: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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

it("retoma só o pedido editável na nova tela e não leva autorizações ou respostas", async () => {
  window.history.replaceState(null, "", "/app/tasks");
  const janela = () => <AssistenteFlutuante organizacao="empresa" usuario="gestor" />;
  const tela = render(janela());
  const botao = (name: string) => screen.getByRole("button", { name });
  fireEvent.click(botao("Abrir Assistente do CRM"));
  const relato = "O boas-vindas Jade QA não chamou a pessoa. Deu bug?";
  vi.mocked(apiClient.post).mockResolvedValue({
    data: {
      resposta: "Confira o número",
      fontes: [],
      referencias: [
        {
          nome: "Boas-vindas Jade QA",
          estado: "Regra pausada",
          href: "/app/webhooks/automacoes/teste",
        },
      ],
    },
  });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: relato } });
  fireEvent.click(botao("Enviar"));
  await screen.findByText("Confira o número");
  expect(screen.getByRole("link", { name: "Boas-vindas Jade QA" })).toHaveAttribute(
    "href",
    "/app/webhooks/automacoes/teste",
  );
  window.history.replaceState(null, "", "/app/connections");
  tela.rerender(janela());
  fireEvent.click(botao("Usar pedido na tela atual"));
  expect(screen.queryByRole("button", { name: /Me oriente|Faça comigo/ })).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue(relato);
  expect(apiClient.post).toHaveBeenCalledTimes(1);
  fireEvent.click(botao("Enviar"));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledTimes(2));
  expect(vi.mocked(apiClient.post).mock.calls[1]?.[1]).toMatchObject({
    modo: "conversar",
    caminho: "/app/connections",
    mensagens: [{ role: "user", content: relato }],
  });
});

it("abre as fontes consultadas para o prazo da tarefa", async () => {
  window.history.replaceState(null, "", "/app/tasks");
  vi.mocked(apiClient.post).mockResolvedValueOnce({
    data: {
      resposta: "Aviso registrado na Central",
      fontes: ["lembretes_de_tarefa", "minhas_tarefas", "alertas"],
    },
  });
  render(<AssistenteFlutuante organizacao="empresa" usuario="gestor" />);
  fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Cadê o aviso da tarefa Orçamento?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  await screen.findByText("Aviso registrado na Central");
  expect(screen.getByRole("link", { name: "Lembretes de tarefa" })).toHaveAttribute(
    "href",
    "/app/settings/notifications",
  );
  expect(screen.getByRole("link", { name: "Tarefas" })).toHaveAttribute(
    "href",
    "/app/tasks?assigned_to=me",
  );
  expect(screen.getByRole("link", { name: "Alertas" })).toHaveAttribute("href", "/app/ai/inbox");
  expect(vi.mocked(apiClient.post).mock.calls[0]?.[1]).toMatchObject({
    fuso_local: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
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

it.each(["sugestão editada", "texto livre"])(
  "continua o mesmo diálogo com %s, sem enviar ao escolher uma opção",
  async (origem) => {
    window.history.replaceState(null, "", "/app/inbox");
    const pergunta = "Onde você percebeu isso?";
    const resposta = "Foi quando a Júlia assumiu ontem";
    vi.mocked(apiClient.post)
      .mockResolvedValueOnce({ data: { resposta: pergunta, fontes: [], sugestoes: ["Na Inbox"] } })
      .mockResolvedValueOnce({ data: { resposta: "Entendi.", fontes: [] } });
    render(<AssistenteFlutuante organizacao="empresa" usuario="gestor" />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
    const campo = screen.getByRole("textbox");
    const enviar = () => fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    fireEvent.change(campo, { target: { value: "Parou de falar" } });
    enviar();
    const botao = await screen.findByRole("button", { name: "Na Inbox" });
    if (origem === "sugestão editada") {
      fireEvent.click(botao);
      expect(campo).toHaveValue("Na Inbox");
      expect(campo).toHaveFocus();
      expect(apiClient.post).toHaveBeenCalledTimes(1);
    }
    fireEvent.change(campo, { target: { value: resposta } });
    enviar();
    await screen.findByText("Entendi.");
    expect(vi.mocked(apiClient.post).mock.calls[1]?.[1]).toMatchObject({
      mensagens: [
        { role: "user", content: "Parou de falar" },
        { role: "assistant", content: pergunta + "\n1. Na Inbox" },
        { role: "user", content: resposta },
      ],
    });
    expect(screen.queryByRole("button", { name: "Na Inbox" })).not.toBeInTheDocument();
  },
);

// Abaixo de `md` a conversa aberta é a camada `z-[45]` do Inbox e cobre o botão
// flutuante (`z-40`). A entrada ali é a vaga na barra da conversa do celular:
// sem ela, de 320 a 767 px, não há como perguntar sobre a conversa aberta.
it("no celular, a barra da conversa oferece a entrada e o pedido sai com a conversa", async () => {
  // O jsdom avalia a largura como computador mesmo com a classe md:hidden.
  const celular = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => celular);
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

it("conversa sem seletor e descarta a revisão ao trocar de tela", async () => {
  window.history.replaceState(null, "", "/app/tasks");
  const client = new QueryClient();
  const janela = () => (
    <QueryClientProvider client={client}>
      <AssistenteFlutuante organizacao="empresa" usuario="gestor" />
    </QueryClientProvider>
  );
  const tela = render(janela());
  const botao = (name: string) => screen.getByRole("button", { name });
  fireEvent.click(botao("Abrir Assistente do CRM"));
  expect(screen.queryByRole("button", { name: /Me oriente|Faça comigo/ })).toBeNull();
  vi.mocked(apiClient.post).mockResolvedValueOnce({
    data: {
      resposta: "Confira o formulário.",
      fontes: [],
      tarefa: { title: "Ligar", description: "", prazo: null, hora: null, para_mim: true },
    },
  });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Crie a tarefa Ligar" } });
  fireEvent.click(botao("Enviar"));
  await screen.findByRole("button", { name: "Revisar tarefa" });
  expect(vi.mocked(apiClient.post).mock.calls[0]?.[1]).toMatchObject({ modo: "conversar" });
  window.history.replaceState(null, "", "/app/agenda");
  tela.rerender(janela());
  window.history.replaceState(null, "", "/app/tasks");
  tela.rerender(janela());
  expect(screen.queryByRole("button", { name: "Revisar tarefa" })).toBeNull();
  expect(apiClient.post).toHaveBeenCalledTimes(1);
});

it("a conversa em curso não é tratada como antiga", async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: [] });
  window.history.replaceState(null, "", "/app/agenda");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistenteFlutuante organizacao="empresa" usuario="gestor" temEquipe />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir Assistente do CRM" }));
  await waitFor(() => expect(apiClient.get).toHaveBeenCalled());
  expect(screen.queryByText(/não ficam guardadas/)).toBeNull();
});

it("mostra a tarefa que saiu da conversa, e o link de volta abre a janela com ela", async () => {
  const volta = "55555555-5555-4555-8555-555555555555";
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => ({
    data: url.endsWith(volta) ? [{ id: "t1", titulo: "Quem espera", situacao: "concluida", resultado: "Três clientes esperam." }] : [],
  }));
  window.history.replaceState(null, "", "/app/agenda?assistente=" + volta);
  const altura = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AssistenteFlutuante organizacao="empresa" usuario="gestor" temEquipe />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole("link", { name: "Quem espera" })).toHaveAttribute("href", "/app/trabalhadores/tarefas/t1");
  expect(screen.getByText("Três clientes esperam.")).toBeInTheDocument();
  // Abre no começo, onde estão as tarefas de antes; a resposta nova leva ao fim.
  expect(screen.getByRole("log").scrollTop).toBe(0);
  expect(screen.getByText(/as mensagens dela não ficam guardadas\. Aqui estão as tarefas/)).toBeInTheDocument();

  vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { resposta: "Vejo na equipe", fontes: [] } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Quem espera hoje?" } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  const nova = await screen.findByText("Vejo na equipe");
  expect(screen.getByRole("log").scrollTop).toBe(900);
  altura.mockRestore();
  for (const antiga of [screen.getByText(/^Esta é uma conversa antiga/), screen.getByRole("link", { name: "Quem espera" })])
    expect(antiga.compareDocumentPosition(nova) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: /equipe/i }));
  expect(pedidoEmMaos).toMatchObject({ texto: "Quem espera hoje?", assistente: { caminho: "/app/agenda" } });
  const { id } = pedidoEmMaos.assistente!;
  expect(vi.mocked(apiClient.get).mock.calls.map(([url]) => url)).toContain("/api/v1/trabalhadores/assistente/" + id);
  Object.assign(pedidoEmMaos, { texto: "", assistente: null });
});
