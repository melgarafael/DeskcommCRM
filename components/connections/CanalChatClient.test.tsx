import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ApiError } from "@/lib/api/types";
import { DICIONARIO } from "@/lib/i18n/dicionario";
import { makeQueryClient } from "@/lib/query/client";
import { CanalChatClient } from "./CanalChatClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post, patch: h.patch, delete: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const ROTA = "/api/v1/channels/webchat";
const CHAVE = "wck_chave-de-teste_1234567890";

const semConexao = {
  connected: false,
  id: null,
  display_name: null,
  status: null,
  public_key: null,
  allowed_origins: [],
  config: {},
};

const comConexao = {
  connected: true,
  id: "conexao-1",
  display_name: "Chat no site",
  status: "WORKING",
  public_key: CHAVE,
  allowed_origins: ["https://loja.exemplo.com.br"],
  config: { titulo: "Fale conosco", coleta: { nome: "opcional", telefone: "opcional", email: "oculto" } },
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.get.mockReset();
  h.post.mockReset();
  h.patch.mockReset();
});

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CanalChatClient />
    </QueryClientProvider>,
  );
}

it("sem conexão: mostra 'Ativar chat no site' e manda os domínios aparados, sem linha vazia", async () => {
  h.get.mockResolvedValue({ data: semConexao });
  h.post.mockResolvedValue({ data: { id: "conexao-1", public_key: CHAVE, allowed_origins: [] } });
  mount();
  await screen.findByRole("button", { name: "Ativar chat no site" });

  const dominios = screen.getByLabelText("Domínios, um por linha") as HTMLTextAreaElement;
  fireEvent.change(dominios, { target: { value: "  https://a.exemplo.com.br \n\n https://b.exemplo.com.br  \n" } });
  fireEvent.click(screen.getByRole("button", { name: "Ativar chat no site" }));

  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith(ROTA, {
      allowed_origins: ["https://a.exemplo.com.br", "https://b.exemplo.com.br"],
    }),
  );
});

it("sem domínios, o aviso diz que o chat só abre pelo link direto", async () => {
  h.get.mockResolvedValue({ data: semConexao });
  mount();
  await screen.findByRole("button", { name: "Ativar chat no site" });
  expect(screen.getByText(/só abre pelo link direto/)).toBeTruthy();
});

it("com conexão: mostra o código para colar com a chave e a origem desta página", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  const codigo = (await screen.findByLabelText("Código para colar no site")) as HTMLTextAreaElement;
  expect(codigo.value).toBe(
    `<script src="${window.location.origin}/webchat.js?k=${CHAVE}" async></script>`,
  );
  expect(codigo.readOnly).toBe(true);
  expect((screen.getByLabelText("Link direto") as HTMLInputElement).value).toBe(
    `${window.location.origin}/chat/${CHAVE}`,
  );
});

it("ao lado de Copiar link há Abrir link, que abre o link direto em outra aba", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  await screen.findByLabelText("Link direto");
  expect(screen.getByRole("button", { name: "Copiar link" })).toBeTruthy();
  const abrir = screen.getByRole("link", { name: "Abrir link" }) as HTMLAnchorElement;
  expect(abrir.getAttribute("href")).toBe(`${window.location.origin}/chat/${CHAVE}`);
  expect(abrir.getAttribute("target")).toBe("_blank");
  expect(abrir.getAttribute("rel")).toBe("noopener noreferrer");
});

it("copiar sem permissão do navegador avisa em vez de falhar em silêncio", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  mount();
  await screen.findByLabelText("Código para colar no site");
  fireEvent.click(screen.getAllByRole("button", { name: "Copiar código" })[0]!);
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
});

it("gerar nova chave pede confirmação antes de chamar o giro", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.post.mockResolvedValue({ data: { id: "conexao-1", public_key: "wck_nova" } });
  mount();
  await screen.findByLabelText("Código para colar no site");

  fireEvent.click(screen.getByRole("button", { name: "Gerar nova chave" }));
  const dialogo = await screen.findByRole("alertdialog");
  expect(within(dialogo).getByText(/deixam de abrir conversas novas/)).toBeTruthy();
  expect(h.post).not.toHaveBeenCalled();

  fireEvent.click(within(dialogo).getByRole("button", { name: "Sim, gerar nova chave" }));
  await waitFor(() => expect(h.post).toHaveBeenCalledWith(`${ROTA}/girar`, {}));
});

it("salvar aparência manda só o título preenchido — campo em branco não muda", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Título");

  fireEvent.change(screen.getByLabelText("Título"), { target: { value: "  Olá, posso ajudar?  " } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar aparência" }));

  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { titulo: "Olá, posso ajudar?" } }));
});

it("salvar coleta leva a coleta inteira, porque o servidor troca o objeto de uma vez", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  const nome = (await screen.findByLabelText("Nome")) as HTMLSelectElement;

  fireEvent.change(nome, { target: { value: "obrigatorio" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar coleta" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      config: { coleta: { nome: "obrigatorio", telefone: "opcional", email: "oculto" } },
    }),
  );
});

it("salvar teto_anonimo manda o número para o servidor; fora de 1 a 200 não envia", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Quantas respostas da IA por conversa");

  const teto = screen.getByLabelText("Quantas respostas da IA por conversa") as HTMLInputElement;

  // Valor válido: digita 5 e salva.
  fireEvent.change(teto, { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar teto" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { teto_anonimo: 5 } }),
  );

  // Valor inválido: não envia e mostra erro.
  fireEvent.change(teto, { target: { value: "201" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar teto" }));
  expect(screen.getByText(/Use um número inteiro de 1 a 200./)).toBeTruthy();
  expect(h.patch).not.toHaveBeenCalledWith(ROTA, { config: { teto_anonimo: 201 } });
});

it("salvar domínios manda só a lista; cor fora do formato #rrggbb não sai", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Cor");

  fireEvent.change(screen.getByLabelText("Cor"), { target: { value: "azul" } });
  expect((screen.getByRole("button", { name: "Salvar aparência" }) as HTMLButtonElement).disabled).toBe(true);

  const dominios = screen.getByLabelText("Domínios, um por linha");
  fireEvent.change(dominios, { target: { value: "https://loja.exemplo.com.br\nhttps://outra.exemplo.com.br" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar domínios" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      allowed_origins: ["https://loja.exemplo.com.br", "https://outra.exemplo.com.br"],
    }),
  );
});

it("erro 422 do servidor aparece no aviso com a mensagem dele", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockRejectedValue(
    new ApiError(422, "invalid_request", undefined, "req-1", "Confira os domínios e a configuração do chat."),
  );
  mount();
  await screen.findByLabelText("Título");

  fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Oi" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar aparência" }));

  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("Confira os domínios e a configuração do chat."),
  );
});

it("copiar com sucesso põe o código exato na área de transferência e avisa", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  mount();
  await screen.findByLabelText("Código para colar no site");

  fireEvent.click(screen.getByRole("button", { name: "Copiar código" }));

  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(`<script src="${window.location.origin}/webchat.js?k=${CHAVE}" async></script>`),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Copiado."));
});

it("falha ao carregar mostra o alerta de erro no lugar da tela", async () => {
  h.get.mockRejectedValue(new Error("rede caiu"));
  mount();
  const alerta = await screen.findByRole("alert");
  expect(alerta.textContent).toBe("Não foi possível carregar o chat no site. Recarregue a página.");
});

it("falha ao gerar a chave mantém o diálogo aberto e avisa", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.post.mockRejectedValue(new Error("falhou"));
  mount();
  await screen.findByLabelText("Código para colar no site");

  fireEvent.click(screen.getByRole("button", { name: "Gerar nova chave" }));
  const dialogo = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialogo).getByRole("button", { name: "Sim, gerar nova chave" }));

  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Não foi possível gerar a chave. Tente de novo."));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

it("mais de 20 domínios mostra o limite e não envia", async () => {
  h.get.mockResolvedValue({ data: semConexao });
  mount();
  await screen.findByRole("button", { name: "Ativar chat no site" });

  const linhas = Array.from({ length: 21 }, (_, i) => `https://site${i}.exemplo.com.br`).join("\n");
  fireEvent.change(screen.getByLabelText("Domínios, um por linha"), { target: { value: linhas } });

  expect(screen.getByText("Use até 20 domínios.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Ativar chat no site" }) as HTMLButtonElement).disabled).toBe(true);
  expect(h.post).not.toHaveBeenCalled();
});

it("depois de salvar, os domínios voltam como o servidor guardou (sem duplicata) e o botão desabilita", async () => {
  const guardado = ["https://loja.exemplo.com.br", "https://outra.exemplo.com.br"];
  h.get
    .mockResolvedValueOnce({ data: comConexao })
    .mockResolvedValue({ data: { ...comConexao, allowed_origins: guardado } });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  const dominios = (await screen.findByLabelText("Domínios, um por linha")) as HTMLTextAreaElement;

  fireEvent.change(dominios, {
    target: { value: "https://loja.exemplo.com.br\nhttps://outra.exemplo.com.br\nHTTPS://OUTRA.exemplo.com.br" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salvar domínios" }));

  await waitFor(() => expect(dominios.value).toBe("https://loja.exemplo.com.br\nhttps://outra.exemplo.com.br"));
  expect((screen.getByRole("button", { name: "Salvar domínios" }) as HTMLButtonElement).disabled).toBe(true);
});

it("pausar o chat pede confirmação antes do PATCH e só então manda pausado true", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByRole("button", { name: "Pausar o chat" });
  expect(screen.queryByText("Pausado")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Pausar o chat" }));
  const dialogo = await screen.findByRole("alertdialog");
  expect(within(dialogo).getByText(/chat indisponível/)).toBeTruthy();
  expect(h.patch).not.toHaveBeenCalled();

  fireEvent.click(within(dialogo).getByRole("button", { name: "Sim, pausar o chat" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { pausado: true } }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Chat pausado. A janela não abre até você retomar."));
});

it("com o chat pausado, mostra o Badge Pausado e retomar não pede confirmação", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, config: { ...comConexao.config, pausado: true } } });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  expect(await screen.findByText("Pausado")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Retomar o chat" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { pausado: false } }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Chat retomado. A janela volta a abrir no seu site."));
});

it("T6 (a): digitar domínios enquanto o PATCH está pendente mantém o que foi digitado", async () => {
  // A 1ª leitura é a da montagem; as seguintes (o refetch depois de salvar) trazem o que o servidor guardou.
  const guardadoNoServidor = { ...comConexao, allowed_origins: ["https://servidor.exemplo.com.br"] };
  h.get.mockResolvedValueOnce({ data: comConexao }).mockResolvedValue({ data: guardadoNoServidor });
  let resolverPatch!: (valor: unknown) => void;
  h.patch.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolverPatch = resolve;
      }),
  );
  mount();
  const dominios = (await screen.findByLabelText("Domínios, um por linha")) as HTMLTextAreaElement;

  fireEvent.change(dominios, { target: { value: "https://nova.exemplo.com.br" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar domínios" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { allowed_origins: ["https://nova.exemplo.com.br"] }),
  );

  // O PATCH ainda está pendente: o usuário altera o campo de novo.
  fireEvent.change(dominios, { target: { value: "https://outra.exemplo.com.br" } });

  // O servidor responde; o componente relê a conexão (2ª chamada ao GET) e devolve a lista guardada.
  resolverPatch({ data: { id: "conexao-1" } });
  await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Alterações salvas."));
  await new Promise((r) => setTimeout(r, 20));

  // Sem a correção, o campo voltaria para "https://servidor.exemplo.com.br".
  expect(dominios.value).toBe("https://outra.exemplo.com.br");
});

it("T6 (b): PATCH ok e refetch falha → 'Alterações salvas.' sem toast de erro", async () => {
  // A 1ª leitura (montagem) funciona; o refetch depois de salvar é que falha.
  h.get.mockResolvedValueOnce({ data: comConexao }).mockRejectedValue(new Error("rede caiu"));
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Título");

  fireEvent.change(screen.getByLabelText("Título"), { target: { value: "Novo título" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar aparência" }));

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Alterações salvas."));
  await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
  await new Promise((r) => setTimeout(r, 20));
  // O PATCH deu certo; só a releitura falhou: não é erro de salvar.
  expect(toast.error).not.toHaveBeenCalled();
});

it("com o cache do app (30 s), gerar nova chave troca o código na tela sem recarregar a página", async () => {
  // O cliente do app considera a leitura fresca por 30 s. Com o cliente padrão do teste (0 s) o
  // defeito não aparece: o recarregar devolvia o cache e a tela seguia com a chave ANTIGA.
  h.get.mockResolvedValueOnce({ data: comConexao }).mockResolvedValue({ data: { ...comConexao, public_key: "wck_nova" } });
  h.post.mockResolvedValue({ data: { id: "conexao-1", public_key: "wck_nova" } });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <CanalChatClient />
    </QueryClientProvider>,
  );
  const codigo = (await screen.findByLabelText("Código para colar no site")) as HTMLTextAreaElement;
  expect(codigo.value).toContain(CHAVE);

  fireEvent.click(screen.getByRole("button", { name: "Gerar nova chave" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Sim, gerar nova chave" }));

  await waitFor(() => expect((screen.getByLabelText("Código para colar no site") as HTMLTextAreaElement).value).toContain("wck_nova"));
  expect(h.get).toHaveBeenCalledTimes(2);
});

it("salvar formato e posicao manda o PATCH com ambos os valores", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Formato");

  const formato = screen.getByLabelText("Formato") as HTMLSelectElement;
  const posicao = screen.getByLabelText("Posição") as HTMLSelectElement;

  fireEvent.change(formato, { target: { value: "painel" } });
  fireEvent.change(posicao, { target: { value: "esquerda" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar formato" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { formato: "painel" } }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Salvar posição" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { posicao: "esquerda" } }),
  );
});

it("salvar formato e salvar posição só ligam quando algo mudou", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  await screen.findByLabelText("Formato");

  const salvarFormato = screen.getByRole("button", { name: "Salvar formato" }) as HTMLButtonElement;
  const salvarPosicao = screen.getByRole("button", { name: "Salvar posição" }) as HTMLButtonElement;
  expect(salvarFormato.disabled).toBe(true);
  expect(salvarPosicao.disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Formato"), { target: { value: "embutido" } });
  expect(salvarFormato.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Formato"), { target: { value: "bolha" } });
  expect(salvarFormato.disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Posição"), { target: { value: "esquerda" } });
  expect(salvarPosicao.disabled).toBe(false);
  fireEvent.click(salvarPosicao);
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { posicao: "esquerda" } }));
});

it("codigo para colar mostra o formato e posicao salvos", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      config: { ...comConexao.config, formato: "painel", posicao: "esquerda" },
    },
  });
  mount();
  const codigo = (await screen.findByLabelText("Código para colar no site")) as HTMLTextAreaElement;
  expect(codigo.value).toContain("&f=painel");
  expect(codigo.value).toContain("&p=esquerda");
});

it("ajustes da janela aparecem com os valores da configuracao", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      config: {
        ...comConexao.config,
        avatar_url: "https://example.com/avatar.png",
        auto_abrir_segundos: 30,
        som: true,
        respostas_rapidas: ["Sim", "Nao"],
      },
    },
  });
  mount();
  await screen.findByLabelText("Avatar");

  const avatar = screen.getByLabelText("Avatar") as HTMLInputElement;
  expect(avatar.value).toBe("https://example.com/avatar.png");

  const autoAbrir = screen.getByLabelText("Abrir sozinho após (segundos)") as HTMLInputElement;
  expect(autoAbrir.value).toBe("30");

  const som = screen.getByLabelText("Tocar som ao chegar resposta") as HTMLInputElement;
  expect(som.checked).toBe(true);

  const respostas = screen.getByLabelText("Respostas rápidas do chat") as HTMLTextAreaElement;
  expect(respostas.value).toBe("Sim\nNao");
});

it("salvar ajustes manda os campos preenchidos pelo PATCH", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Avatar");

  fireEvent.change(screen.getByLabelText("Avatar"), { target: { value: "https://example.com/novo.png" } });
  fireEvent.change(screen.getByLabelText("Abrir sozinho após (segundos)"), { target: { value: "45" } });
  fireEvent.click(screen.getByLabelText("Tocar som ao chegar resposta"));
  fireEvent.change(screen.getByLabelText("Respostas rápidas do chat"), { target: { value: "Oi\nTchau" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      config: {
        avatar_url: "https://example.com/novo.png",
        auto_abrir_segundos: 45,
        som: true,
        respostas_rapidas: ["Oi", "Tchau"],
      },
    }),
  );
});

it("mudar so o som manda apenas som", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Avatar");

  fireEvent.click(screen.getByLabelText("Tocar som ao chegar resposta"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { som: true } }));
});

it("auto-abrir em branco desliga e envia 0", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, config: { ...comConexao.config, auto_abrir_segundos: 30 } },
  });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Abrir sozinho após (segundos)");

  fireEvent.change(screen.getByLabelText("Abrir sozinho após (segundos)"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { auto_abrir_segundos: 0 } }),
  );
});

it("auto-abrir ausente e campo em branco nao liga o botao salvar ajustes", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Abrir sozinho após (segundos)");

  fireEvent.change(screen.getByLabelText("Abrir sozinho após (segundos)"), {
    target: { value: "" },
  });

  expect(
    (screen.getByRole("button", { name: "Salvar ajustes" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(h.patch).not.toHaveBeenCalled();
});

it("avatar invalido mostra erro em portugues e nao envia", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Avatar");

  fireEvent.change(screen.getByLabelText("Avatar"), { target: { value: "http://inseguro.com/a.png" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  expect(screen.getByText("Use https:// na URL do avatar.")).toBeTruthy();
  expect(h.patch).not.toHaveBeenCalled();
});

it("auto_abrir_segundos invalido mostra erro e nao envia", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Abrir sozinho após (segundos)");

  fireEvent.change(screen.getByLabelText("Abrir sozinho após (segundos)"), { target: { value: "121" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  expect(screen.getByText("Use um número inteiro de 0 a 120 segundos.")).toBeTruthy();
  expect(h.patch).not.toHaveBeenCalled();
});

it("mais de 5 respostas rapidas mostra erro e nao envia", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Respostas rápidas do chat");

  fireEvent.change(screen.getByLabelText("Respostas rápidas do chat"), {
    target: { value: ["1", "2", "3", "4", "5", "6"].join("\n") },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  expect(screen.getByText("Use até 5 respostas rápidas, de 1 a 80 caracteres cada.")).toBeTruthy();
  expect(h.patch).not.toHaveBeenCalled();
});

it("apagar respostas rapidas envia array vazio", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, config: { ...comConexao.config, respostas_rapidas: ["Sim"] } },
  });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Respostas rápidas do chat");

  fireEvent.change(screen.getByLabelText("Respostas rápidas do chat"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      config: { respostas_rapidas: [] },
    }),
  );
});

it("salvar ajustes so liga quando algo mudou", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  await screen.findByLabelText("Avatar");

  const salvar = screen.getByRole("button", { name: "Salvar ajustes" }) as HTMLButtonElement;
  expect(salvar.disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Avatar"), { target: { value: "https://example.com/a.png" } });
  expect(salvar.disabled).toBe(false);

  fireEvent.change(screen.getByLabelText("Avatar"), { target: { value: "" } });
  expect(salvar.disabled).toBe(true);
});

it("som desmarcado e marcado volta ao estado inicial desliga o botao", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  await screen.findByLabelText("Tocar som ao chegar resposta");

  const salvar = screen.getByRole("button", { name: "Salvar ajustes" }) as HTMLButtonElement;
  expect(salvar.disabled).toBe(true);

  fireEvent.click(screen.getByLabelText("Tocar som ao chegar resposta"));
  expect(salvar.disabled).toBe(false);

  fireEvent.click(screen.getByLabelText("Tocar som ao chegar resposta"));
  expect(salvar.disabled).toBe(true);
});

it("depois de salvar o som, a caixinha mostra o que o servidor guardou e o botão desliga", async () => {
  h.get
    .mockResolvedValueOnce({ data: comConexao })
    .mockResolvedValue({ data: { ...comConexao, config: { ...comConexao.config, som: true } } });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Tocar som ao chegar resposta");

  fireEvent.click(screen.getByLabelText("Tocar som ao chegar resposta"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { som: true } }));
  await waitFor(() => expect(h.get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());

  const som = screen.getByLabelText("Tocar som ao chegar resposta") as HTMLInputElement;
  await waitFor(() => expect(som.checked).toBe(true));
  expect((screen.getByRole("button", { name: "Salvar ajustes" }) as HTMLButtonElement).disabled).toBe(true);
});

it("apagar o avatar manda avatar_url vazio, e não um PATCH vazio que diz 'salvo'", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, config: { ...comConexao.config, avatar_url: "https://example.com/a.png" } },
  });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  await screen.findByLabelText("Avatar");

  fireEvent.change(screen.getByLabelText("Avatar"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar ajustes" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { avatar_url: "" } }));
});

it("teto_anonimo aceita 150 (entre 100 e 200) e em branco não envia nada", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: { id: "conexao-1" } });
  mount();
  const teto = (await screen.findByLabelText("Quantas respostas da IA por conversa")) as HTMLInputElement;

  // Nunca salvo e em branco: o botão está desligado (vale o padrão 20, nada a enviar).
  expect(teto.value).toBe("");
  expect((screen.getByRole("button", { name: "Salvar teto" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(teto, { target: { value: "150" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar teto" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { teto_anonimo: 150 } }),
  );
});

it("o exemplo do campo de respostas rápidas passa por t() e tem tradução em espanhol", () => {
  const fonte = readFileSync(resolve(__dirname, "CanalChatClient.tsx"), "utf8");
  expect(fonte).not.toMatch(/placeholder="Ex\.: Sim"/);
  expect(fonte).toMatch(/placeholder=\{t\("Ex\.: Sim"\)\}/);
  expect(DICIONARIO["Ex.: Sim"]?.es).toBe("Ej.: Sí");
});

/** --- Tema por canal: tema da janela e bolha no site --- */

it("tema da janela: sem nada salvo, os campos nascem no padrão e o botão começa desligado", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  const corSecundaria = (await screen.findByLabelText("Cor secundária")) as HTMLInputElement;
  expect(corSecundaria.value).toBe("");
  expect((screen.getByLabelText("Fonte da janela") as HTMLSelectElement).value).toBe("sistema");
  expect((screen.getByLabelText("Tamanho do avatar") as HTMLSelectElement).value).toBe("normal");
  expect((screen.getByLabelText("Mostrar Online no cabeçalho") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText("Mostrar que a resposta está a caminho") as HTMLInputElement).checked).toBe(false);
  expect((screen.getByRole("button", { name: "Salvar tema" }) as HTMLButtonElement).disabled).toBe(true);
});

it("tema da janela: mostra o que está salvo", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      tema: {
        cor_secundaria: "#ff5500",
        fonte: "sora",
        mostrar_online: true,
        avatar_tamanho: "grande",
        mostrar_digitando: true,
      },
    },
  });
  mount();
  expect(((await screen.findByLabelText("Cor secundária")) as HTMLInputElement).value).toBe("#ff5500");
  expect((screen.getByLabelText("Fonte da janela") as HTMLSelectElement).value).toBe("sora");
  expect((screen.getByLabelText("Tamanho do avatar") as HTMLSelectElement).value).toBe("grande");
  expect((screen.getByLabelText("Mostrar Online no cabeçalho") as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("Mostrar que a resposta está a caminho") as HTMLInputElement).checked).toBe(true);
});

it("tema da janela: salvar manda só o que mudou", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { fonte: "sora" } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor secundária"), { target: { value: " #FF5500 " } });
  fireEvent.click(screen.getByLabelText("Mostrar Online no cabeçalho"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { cor_secundaria: "#FF5500", mostrar_online: true } }),
  );
});

it("tema da janela: cada campo vai com o nome e o valor que o servidor aceita", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Fonte da janela"), { target: { value: "inter" } });
  fireEvent.change(screen.getByLabelText("Tamanho do avatar"), { target: { value: "grande" } });
  fireEvent.click(screen.getByLabelText("Mostrar que a resposta está a caminho"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      tema: { fonte: "inter", avatar_tamanho: "grande", mostrar_digitando: true },
    }),
  );
});

it("tema da janela: cor secundária inválida avisa e não deixa salvar", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor secundária"), { target: { value: "laranja" } });
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("#rrggbb");
  expect((screen.getByRole("button", { name: "Salvar tema" }) as HTMLButtonElement).disabled).toBe(true);
  expect(h.patch).not.toHaveBeenCalled();
});

it("tema da janela: apagar a cor secundária salva manda vazio, que é o pedido de tirar", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { cor_secundaria: "#ff5500" } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor secundária"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { cor_secundaria: "" } }));
});

it("tema da janela: voltar ao valor salvo desliga o botão de novo", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  const fonte = await screen.findByLabelText("Fonte da janela");
  const salvar = screen.getByRole("button", { name: "Salvar tema" }) as HTMLButtonElement;
  fireEvent.change(fonte, { target: { value: "sora" } });
  expect(salvar.disabled).toBe(false);
  fireEvent.change(fonte, { target: { value: "sistema" } });
  expect(salvar.disabled).toBe(true);
});

it("tema da janela: depois de salvar, os campos voltam com o que o servidor guardou", async () => {
  h.get
    .mockResolvedValueOnce({ data: comConexao })
    .mockResolvedValue({ data: { ...comConexao, tema: { cor_secundaria: "#ff5500" } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor secundária"), { target: { value: "#FF5500" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect((screen.getByLabelText("Cor secundária") as HTMLInputElement).value).toBe("#ff5500"));
  expect((screen.getByRole("button", { name: "Salvar tema" }) as HTMLButtonElement).disabled).toBe(true);
});

it("bolha no site: mostra o que está salvo", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      tema: {
        bolha: { texto: "Olá! Como posso ajudar?", imagem_url: "https://cdn.exemplo.com.br/mascote.gif", cor: "#0b3d91" },
      },
    },
  });
  mount();
  expect(((await screen.findByLabelText("Frase da bolha")) as HTMLInputElement).value).toBe("Olá! Como posso ajudar?");
  expect((screen.getByLabelText("Imagem da bolha") as HTMLInputElement).value).toBe(
    "https://cdn.exemplo.com.br/mascote.gif",
  );
  expect((screen.getByLabelText("Cor da bolha") as HTMLInputElement).value).toBe("#0b3d91");
  expect((screen.getByRole("button", { name: "Salvar bolha" }) as HTMLButtonElement).disabled).toBe(true);
});

it("bolha no site: salvar manda o objeto bolha inteiro, aparado, só com o que está preenchido", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, tema: { bolha: { texto: "Oi", cor: "#0b3d91" } } },
  });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Imagem da bolha"), {
    target: { value: "  https://cdn.exemplo.com.br/mascote.png " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salvar bolha" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      tema: { bolha: { texto: "Oi", imagem_url: "https://cdn.exemplo.com.br/mascote.png", cor: "#0b3d91" } },
    }),
  );
});

it("bolha no site: apagar tudo manda bolha vazia, que tira o tema da bolha", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, tema: { bolha: { texto: "Oi" } } },
  });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Frase da bolha"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar bolha" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { bolha: {} } }));
});

it.each([
  ["http comum", "http://cdn.exemplo.com.br/a.png"],
  ["javascript:", "javascript:alert(1)"],
  ["data:", "data:image/png;base64,abc"],
  ["texto que não é URL", "mascote.png"],
])("bolha no site: imagem inválida (%s) avisa e não deixa salvar", async (_nome, valor) => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  fireEvent.change(await screen.findByLabelText("Imagem da bolha"), { target: { value: valor } });
  const secao = screen.getByRole("heading", { name: "Bolha no site" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("https://");
  expect((screen.getByRole("button", { name: "Salvar bolha" }) as HTMLButtonElement).disabled).toBe(true);
});

it("bolha no site: cor inválida avisa e não deixa salvar", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor da bolha"), { target: { value: "#12" } });
  const secao = screen.getByRole("heading", { name: "Bolha no site" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("#rrggbb");
  expect((screen.getByRole("button", { name: "Salvar bolha" }) as HTMLButtonElement).disabled).toBe(true);
});

it("bolha no site: a frase não passa de 60 caracteres no campo", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  expect(((await screen.findByLabelText("Frase da bolha")) as HTMLInputElement).maxLength).toBe(60);
  expect((screen.getByLabelText("Imagem da bolha") as HTMLInputElement).maxLength).toBe(300);
});

it("o que a tela do tema manda vai em `tema`, nunca em `config`, e passa no schema do tema", async () => {
  const { temaDoChatSchema } = await import("@/lib/channels/webchat/config");
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Cor secundária"), { target: { value: "#ff5500" } });
  fireEvent.change(screen.getByLabelText("Fonte da janela"), { target: { value: "sora" } });
  fireEvent.change(screen.getByLabelText("Tamanho do avatar"), { target: { value: "grande" } });
  fireEvent.click(screen.getByLabelText("Mostrar Online no cabeçalho"));
  fireEvent.click(screen.getByLabelText("Mostrar que a resposta está a caminho"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(1));

  fireEvent.change(screen.getByLabelText("Frase da bolha"), { target: { value: "Olá! Como posso ajudar?" } });
  fireEvent.change(screen.getByLabelText("Imagem da bolha"), {
    target: { value: "https://cdn.exemplo.com.br/mascote.gif" },
  });
  fireEvent.change(screen.getByLabelText("Cor da bolha"), { target: { value: "#0b3d91" } });
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Salvar bolha" }) as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Salvar bolha" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(2));

  for (const chamada of h.patch.mock.calls) {
    const corpo = chamada[1] as { config?: unknown; tema?: unknown };
    expect(corpo).not.toHaveProperty("config");
    expect(temaDoChatSchema.safeParse(corpo.tema).success).toBe(true);
  }
});

it("resposta sem `tema` (servidor de versão anterior): a tela abre sem tema, sem quebrar", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  expect(((await screen.findByLabelText("Frase da bolha")) as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Fonte da janela") as HTMLSelectElement).value).toBe("sistema");
});

it("salvar a aparência de sempre continua indo em `config`, sem levar tema junto", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { fonte: "sora", bolha: { texto: "Oi" } } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Título"), { target: { value: "Novo título" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar aparência" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { config: { titulo: "Novo título" } }));
});

it("o campo da imagem da bolha e o do avatar avisam para usar imagem leve", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  const bolha = (await screen.findByRole("heading", { name: "Bolha no site" })).closest("section")!;
  expect(within(bolha).getByText(/imagem leve.*toda página do seu site/)).toBeDefined();
  const ajustes = screen.getByRole("heading", { name: "Ajustes da janela" }).closest("section")!;
  expect(within(ajustes).getByText(/imagem leve.*sempre que a janela do chat carrega/)).toBeDefined();
});

/** --- Tema do protótipo: cabeçalho, boas-vindas, aceite e atalhos --- */

const semColeta = { nome: "oculto", telefone: "oculto", email: "oculto" } as const;

it("cabeçalho, boas-vindas e campo: mostram o que está salvo e salvam só o que mudou, em `tema`", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, tema: { subtitulo: "Atendimento", boas_vindas_titulo: "Olá!", placeholder: "Escreva aqui" } },
  });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  const subtitulo = (await screen.findByLabelText("Subtítulo do cabeçalho")) as HTMLInputElement;
  expect(subtitulo.value).toBe("Atendimento");
  expect(subtitulo.maxLength).toBe(60);
  const titulo = screen.getByLabelText("Título das boas-vindas") as HTMLInputElement;
  expect(titulo.value).toBe("Olá!");
  expect(titulo.maxLength).toBe(80);
  const campo = screen.getByLabelText("Texto de exemplo do campo de mensagem") as HTMLInputElement;
  expect(campo.value).toBe("Escreva aqui");
  expect(campo.maxLength).toBe(60);

  fireEvent.change(subtitulo, { target: { value: "  Atendimento · online agora " } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { subtitulo: "Atendimento · online agora" } }),
  );
});

it("apagar um texto salvo do tema manda vazio, que é o pedido de tirar", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { subtitulo: "Atendimento", placeholder: "Escreva aqui" } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Subtítulo do cabeçalho"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Texto de exemplo do campo de mensagem"), { target: { value: "  " } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { subtitulo: "", placeholder: "" } }));
});

it("aceite sem o passo: a caixa explica o que muda e vai como aceite_ao_enviar", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, config: { ...comConexao.config, coleta: semColeta } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  const caixa = (await screen.findByLabelText("Sem o passo Aceitar e continuar")) as HTMLInputElement;
  expect(caixa.checked).toBe(false);
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).getByText(/aviso de privacidade sempre à vista.*primeira mensagem do visitante/)).toBeDefined();

  fireEvent.click(caixa);
  // Com a coleta toda oculta, não há aviso de que o passo continua.
  expect(within(secao).queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { aceite_ao_enviar: true } }));
});

it("aceite sem o passo com coleta à vista: a tela avisa que o passo de aceite continua", async () => {
  // A conexão de exemplo pede nome e telefone como opcionais.
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  fireEvent.click(await screen.findByLabelText("Sem o passo Aceitar e continuar"));
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("o passo de aceite continua aparecendo");
});

it("atalhos: sem nenhum salvo, a lista começa vazia e o salvar desligado", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  mount();
  await screen.findByRole("heading", { name: "Atalhos da boas-vindas" });
  expect(screen.getByText("Nenhum atalho. A janela abre sem atalhos.")).toBeDefined();
  expect((screen.getByRole("button", { name: "Salvar atalhos" }) as HTMLButtonElement).disabled).toBe(true);
});

it("atalhos: adicionar, preencher e salvar manda a lista inteira, aparada, em `tema.atalhos`", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar atalho" }));
  // Atalho novo sem texto: avisa e não deixa salvar.
  const secao = screen.getByRole("heading", { name: "Atalhos da boas-vindas" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("precisa de um texto");
  expect((screen.getByRole("button", { name: "Salvar atalhos" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Texto do atalho 1"), { target: { value: "  Quero um orçamento " } });
  fireEvent.change(screen.getByLabelText("Ícone do atalho 1"), { target: { value: "obra" } });
  fireEvent.click(screen.getByRole("button", { name: "Adicionar atalho" }));
  fireEvent.change(screen.getByLabelText("Texto do atalho 2"), { target: { value: "Falar com uma pessoa" } });
  fireEvent.click(within(secao).getAllByLabelText("Secundário (largura total, sem ícone)")[1]!);
  fireEvent.click(screen.getByRole("button", { name: "Salvar atalhos" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      tema: {
        atalhos: [
          { rotulo: "Quero um orçamento", icone: "obra" },
          { rotulo: "Falar com uma pessoa", icone: "chat", secundario: true },
        ],
      },
    }),
  );
});

it("atalhos: o seletor de ícone oferece exatamente os ícones que o servidor aceita", async () => {
  const { ICONES_DE_ATALHO } = await import("@/lib/channels/webchat/icones-de-atalho");
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { atalhos: [{ rotulo: "Oi", icone: "estrela" }] } } });
  mount();
  const seletor = (await screen.findByLabelText("Ícone do atalho 1")) as HTMLSelectElement;
  expect(seletor.value).toBe("estrela");
  expect(Array.from(seletor.options).map((o) => o.value)).toEqual([...ICONES_DE_ATALHO]);
  for (const opcao of Array.from(seletor.options)) expect(opcao.textContent).not.toBe("");
});

it("atalhos: subir, descer e remover mudam a ordem que vai para o servidor", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      tema: {
        atalhos: [
          { rotulo: "Um", icone: "obra" },
          { rotulo: "Dois", icone: "loja" },
          { rotulo: "Três", icone: "chat" },
        ],
      },
    },
  });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  await screen.findByLabelText("Texto do atalho 3");
  // O primeiro não sobe e o último não desce.
  expect((screen.getByRole("button", { name: "Subir o atalho 1" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Descer o atalho 3" }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Descer o atalho 1" })); // Dois, Um, Três
  fireEvent.click(screen.getByRole("button", { name: "Subir o atalho 3" })); // Dois, Três, Um
  fireEvent.click(screen.getByRole("button", { name: "Remover o atalho 1" })); // Três, Um
  expect((screen.getByLabelText("Texto do atalho 1") as HTMLInputElement).value).toBe("Três");
  fireEvent.click(screen.getByRole("button", { name: "Salvar atalhos" }));
  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      tema: {
        atalhos: [
          { rotulo: "Três", icone: "chat" },
          { rotulo: "Um", icone: "obra" },
        ],
      },
    }),
  );
});

it("atalhos: remover todos manda a lista vazia, que tira os atalhos", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { atalhos: [{ rotulo: "Um", icone: "obra" }] } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Remover o atalho 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Salvar atalhos" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { atalhos: [] } }));
});

it("atalhos: no oitavo, o botão de adicionar desliga; voltar à lista salva desliga o salvar", async () => {
  const oito = Array.from({ length: 8 }, (_, i) => ({ rotulo: `Atalho ${i + 1}`, icone: "chat" }));
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { atalhos: oito } } });
  mount();
  await screen.findByLabelText("Texto do atalho 8");
  expect((screen.getByRole("button", { name: "Adicionar atalho" }) as HTMLButtonElement).disabled).toBe(true);
  const salvar = screen.getByRole("button", { name: "Salvar atalhos" }) as HTMLButtonElement;
  expect(salvar.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Texto do atalho 1"), { target: { value: "Outro" } });
  expect(salvar.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("Texto do atalho 1"), { target: { value: "Atalho 1" } });
  expect(salvar.disabled).toBe(true);
  expect((screen.getByLabelText("Texto do atalho 1") as HTMLInputElement).maxLength).toBe(60);
});

it("o que a tela do tema do protótipo manda passa no schema do tema, e nada vai em `config`", async () => {
  const { temaDoChatSchema } = await import("@/lib/channels/webchat/config");
  h.get.mockResolvedValue({ data: { ...comConexao, config: { ...comConexao.config, coleta: semColeta } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  fireEvent.change(await screen.findByLabelText("Subtítulo do cabeçalho"), { target: { value: "Atendimento" } });
  fireEvent.change(screen.getByLabelText("Título das boas-vindas"), { target: { value: "Olá!" } });
  fireEvent.change(screen.getByLabelText("Texto de exemplo do campo de mensagem"), { target: { value: "Escreva aqui" } });
  fireEvent.click(screen.getByLabelText("Sem o passo Aceitar e continuar"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole("button", { name: "Adicionar atalho" }));
  fireEvent.change(screen.getByLabelText("Texto do atalho 1"), { target: { value: "Quero um orçamento" } });
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Salvar atalhos" }) as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "Salvar atalhos" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledTimes(2));

  for (const chamada of h.patch.mock.calls) {
    const corpo = chamada[1] as { config?: unknown; tema?: unknown };
    expect(corpo).not.toHaveProperty("config");
    expect(temaDoChatSchema.safeParse(corpo.tema).success).toBe(true);
  }
});

/** --- Texto sobre a cor, e aceite com aberturas --- */

it("texto sobre a cor: nasce no automático, mostra o que está salvo e vai como `tema.texto_sobre_cor`", async () => {
  h.get.mockResolvedValue({ data: comConexao });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  const seletor = (await screen.findByLabelText("Texto sobre a cor secundária e a cor da bolha")) as HTMLSelectElement;
  expect(seletor.value).toBe("automatico");
  expect(Array.from(seletor.options).map((o) => o.value)).toEqual(["automatico", "claro", "escuro"]);
  fireEvent.change(seletor, { target: { value: "claro" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar tema" }));
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { texto_sobre_cor: "claro" } }));
});

it("texto sobre a cor: claro sobre um verde médio avisa do pouco contraste, e NÃO impede salvar", async () => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { cor_secundaria: "#0db044" } } });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  const seletor = await screen.findByLabelText("Texto sobre a cor secundária e a cor da bolha");
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  // No automático não há aviso.
  expect(within(secao).queryByRole("alert")).toBeNull();

  fireEvent.change(seletor, { target: { value: "claro" } });
  expect(within(secao).getByRole("alert").textContent).toContain("pouco contraste");
  const salvar = screen.getByRole("button", { name: "Salvar tema" }) as HTMLButtonElement;
  expect(salvar.disabled).toBe(false);
  fireEvent.click(salvar);
  await waitFor(() => expect(h.patch).toHaveBeenCalledWith(ROTA, { tema: { texto_sobre_cor: "claro" } }));
});

it.each([
  ["claro sobre azul escuro", "#0b3d91", "claro"],
  ["escuro sobre amarelo", "#ffeb3b", "escuro"],
])("texto sobre a cor: %s tem contraste bom, sem aviso", async (_nome, cor, escolha) => {
  h.get.mockResolvedValue({ data: { ...comConexao, tema: { cor_secundaria: cor } } });
  mount();
  fireEvent.change(await screen.findByLabelText("Texto sobre a cor secundária e a cor da bolha"), {
    target: { value: escolha },
  });
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).queryByRole("alert")).toBeNull();
});

it("texto sobre a cor: o aviso também olha a cor da bolha e a cor que está sendo digitada", async () => {
  h.get.mockResolvedValue({
    data: { ...comConexao, tema: { cor_secundaria: "#0b3d91", texto_sobre_cor: "claro", bolha: { cor: "#0b3d91" } } },
  });
  mount();
  await screen.findByLabelText("Texto sobre a cor secundária e a cor da bolha");
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).queryByRole("alert")).toBeNull();
  // A cor da bolha muda para um amarelo claro: branco sobre ela não se lê.
  fireEvent.change(screen.getByLabelText("Cor da bolha"), { target: { value: "#ffeb3b" } });
  expect(within(secao).getByRole("alert").textContent).toContain("pouco contraste");
});

it("aceite sem o passo com aberturas pelo botão: a tela avisa que o passo de aceite continua", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      config: {
        ...comConexao.config,
        coleta: { nome: "oculto", telefone: "oculto", email: "oculto" },
        aberturas: [{ botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "Oi" }],
      },
    },
  });
  mount();
  fireEvent.click(await screen.findByLabelText("Sem o passo Aceitar e continuar"));
  const secao = screen.getByRole("heading", { name: "Tema da janela" }).closest("section")!;
  expect(within(secao).getByRole("alert").textContent).toContain("botões de agente");
});

it("atalhos: descrição e resposta pronta carregam o que está salvo, e a tela explica o que cada uma faz", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      tema: {
        atalhos: [
          { rotulo: "Quero um orçamento", icone: "obra", descricao: "Obras e reformas", resposta: "Claro! Para qual cidade?" },
          { rotulo: "Onde comprar", icone: "loja" },
        ],
      },
    },
  });
  mount();
  const descricao = (await screen.findByLabelText("Descrição do atalho 1 (opcional)")) as HTMLInputElement;
  const resposta = screen.getByLabelText("Resposta pronta do atalho 1 (opcional)") as HTMLTextAreaElement;
  expect(descricao.value).toBe("Obras e reformas");
  expect(resposta.value).toBe("Claro! Para qual cidade?");
  // Os mesmos tetos do servidor.
  expect(descricao.maxLength).toBe(60);
  expect(resposta.maxLength).toBe(500);
  expect((screen.getByLabelText("Descrição do atalho 2 (opcional)") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Resposta pronta do atalho 2 (opcional)") as HTMLTextAreaElement).value).toBe("");
  // Nada mudou ainda.
  expect((screen.getByRole("button", { name: "Salvar atalhos" }) as HTMLButtonElement).disabled).toBe(true);

  const secao = screen.getByRole("heading", { name: "Atalhos da boas-vindas" }).closest("section")!;
  expect(secao.textContent).toContain("sem passar pelo agente de IA");
  expect(secao.textContent).toContain("O agente entra a partir da mensagem seguinte");
  expect(secao.textContent).toContain("a mensagem enviada continua sendo o texto do atalho");
});

it("atalhos: descrição e resposta pronta vão aparadas, e campo em branco não vai (é o jeito de tirar)", async () => {
  h.get.mockResolvedValue({
    data: {
      ...comConexao,
      tema: {
        atalhos: [
          { rotulo: "Quero um orçamento", icone: "obra", descricao: "Obras e reformas", resposta: "Claro! Para qual cidade?" },
          { rotulo: "Onde comprar", icone: "loja" },
        ],
      },
    },
  });
  h.patch.mockResolvedValue({ data: {} });
  mount();
  // Limpar a descrição do primeiro tira o campo; o segundo ganha descrição e resposta de várias linhas.
  fireEvent.change(await screen.findByLabelText("Descrição do atalho 1 (opcional)"), { target: { value: "   " } });
  fireEvent.change(screen.getByLabelText("Descrição do atalho 2 (opcional)"), { target: { value: "  Lojas e revendas " } });
  fireEvent.change(screen.getByLabelText("Resposta pronta do atalho 2 (opcional)"), {
    target: { value: "  Temos lojas em duas cidades:\n[[Campinas]]\n[[Santos]]  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Salvar atalhos" }));

  await waitFor(() =>
    expect(h.patch).toHaveBeenCalledWith(ROTA, {
      tema: {
        atalhos: [
          { rotulo: "Quero um orçamento", icone: "obra", resposta: "Claro! Para qual cidade?" },
          {
            rotulo: "Onde comprar",
            icone: "loja",
            descricao: "Lojas e revendas",
            resposta: "Temos lojas em duas cidades:\n[[Campinas]]\n[[Santos]]",
          },
        ],
      },
    }),
  );
});
