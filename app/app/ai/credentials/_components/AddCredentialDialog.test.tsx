/**
 * O diálogo pedia "Provider / Label / API key" e nada mais. Quem nunca abriu
 * conta num provedor não sabia qual escolher nem onde a chave mora.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AddCredentialDialog } from "./AddCredentialDialog";
import type { ProvedorComChave } from "@/lib/ai/pontos/provedores";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import tr from "@/lib/i18n/traducoes/tr.json";

const api = vi.hoisted(() => ({ post: vi.fn() }));
/** O `toast` é lido nas asserções: o aviso do provedor da assinatura sai por ele (#2952). */
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  loading: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../_actions", () => ({ refreshCredentialsView: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("sonner", () => ({ toast }));

function montar(providerInicial?: ProvedorComChave) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <AddCredentialDialog open onOpenChange={() => {}} providerInicial={providerInicial} />
    </QueryClientProvider>,
  );
}

describe("AddCredentialDialog — ajuda ao escolher", () => {
  it("traduz o provedor embutido sem traduzir o nome enviado pela pessoa", async () => {
    const nome = "Provedor personalizado (compatível com OpenAI)";
    api.post.mockReset().mockImplementation((url: string) => Promise.resolve({
      data: url.endsWith("/credentials/test") ? { ok: true, models: ["modelo"], error: null } : { id: "tr-custom" },
    }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <IdiomaProvider locale="tr">
          <AddCredentialDialog open onOpenChange={() => {}} providerInicial="custom" />
        </IdiomaProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("combobox")).toHaveTextContent(tr[nome]);
    fireEvent.change(screen.getByLabelText(tr.Nome), { target: { value: nome } });
    fireEvent.change(screen.getByLabelText(tr.Chave), { target: { value: "chave-ficticia-123" } });
    fireEvent.change(screen.getByLabelText(tr["Endereço (base URL)"]), { target: { value: "https://example.test/v1" } });
    fireEvent.click(screen.getByRole("button", { name: tr["Salvar e validar"] }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/api/v1/ai/credentials", expect.objectContaining({ provider: "custom", label: nome })));
    api.post.mockReset();
  });
  it("mostra quando usar o provedor selecionado (Anthropic por padrão)", () => {
    montar();
    expect(screen.getByText(/padrão recomendado para conversar com o cliente/)).toBeInTheDocument();
  });

  it("linka para onde pegar a chave do provedor selecionado", () => {
    montar();
    expect(screen.getByRole("link", { name: "Onde pegar a chave" })).toHaveAttribute(
      "href",
      "https://console.anthropic.com/settings/keys",
    );
  });

  it("o nome é opcional: só a chave salva, com o nome do provedor", async () => {
    // Medido em campo: o leigo colava só a chave e era barrado num "Nome"
    // obrigatório que não entendia.
    api.post.mockResolvedValue({ data: { id: "c1" } });
    montar("typesafe");
    expect(screen.getByLabelText("Nome")).not.toBeRequired();
    fireEvent.change(screen.getByLabelText("Chave"), { target: { value: "apikey_0123456789abcdef" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith("/api/v1/ai/credentials", {
      provider: "typesafe",
      label: "Jev (TypeSafe AI)",
      api_key: "apikey_0123456789abcdef",
    });
  });

  it("placeholder da chave é o prefixo do provedor, não 'sk-...' genérico", () => {
    montar();
    expect(screen.getByLabelText("Chave")).toHaveAttribute("placeholder", "sk-ant-…");
  });

  it("provedor personalizado: pede a base URL e SÓ grava depois do teste passar", async () => {
    // Medido: o endereço é escolha do operador, então há algo a provar ANTES
    // de gravar. O teste falha aqui — e a criação nem chega a ser chamada.
    api.post.mockClear();
    api.post.mockImplementation((url: string) =>
      url.endsWith("/credentials/test")
        ? Promise.resolve({ data: { ok: false, models: [], error: "provider_status_404" } })
        : Promise.resolve({ data: { id: "c1" } }),
    );
    montar("custom");

    expect(screen.getByLabelText("Endereço (base URL)")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Chave"), {
      target: { value: "sk-gateway-0123456789" },
    });
    fireEvent.change(screen.getByLabelText("Endereço (base URL)"), {
      target: { value: "https://gw.exemplo/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/api/v1/ai/credentials/test", {
        base_url: "https://gw.exemplo/v1",
        api_key: "sk-gateway-0123456789",
      }),
    );

    // Nada gravado: com o teste reprovado, a criação não acontece.
    expect(api.post).not.toHaveBeenCalledWith("/api/v1/ai/credentials", expect.anything());

    // E a tela diz o que deu errado, no campo que a pessoa acabou de preencher.
    expect(await screen.findByText(/não respondeu em \/models/)).toBeInTheDocument();
  });

  it("provedor personalizado: teste aprovado, aí sim a credencial é criada", async () => {
    api.post.mockClear();
    api.post.mockImplementation((url: string) =>
      url.endsWith("/credentials/test")
        ? Promise.resolve({ data: { ok: true, models: ["gpt-x"], error: null } })
        : Promise.resolve({ data: { id: "c2" } }),
    );
    montar("custom");

    fireEvent.change(screen.getByLabelText("Chave"), {
      target: { value: "sk-gateway-0123456789" },
    });
    fireEvent.change(screen.getByLabelText("Endereço (base URL)"), {
      target: { value: "https://gw.exemplo/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/api/v1/ai/credentials", {
        provider: "custom",
        label: "Provedor personalizado (compatível com OpenAI)",
        api_key: "sk-gateway-0123456789",
        base_url: "https://gw.exemplo/v1",
      }),
    );
  });
});

/**
 * (#2952) Com a credencial da assinatura validada, o formulário ainda exigia
 * uma chave que NÃO existe para esse provedor — a conta se conecta pelo login
 * (PKCE). O vazio passa a ser aceito SÓ ali; nos demais provedores a chave
 * continua sendo cobrada com o mesmo rigor de antes.
 */
describe("AddCredentialDialog — a chave no provedor da assinatura (#2952)", () => {
  const MENSAGEM_DA_ASSINATURA =
    "A conta do ChatGPT não se cadastra colando uma chave: ela se conecta pelo botão de login em IA › Credenciais.";

  it("aceita salvar sem chave e diz onde a conta se conecta", async () => {
    api.post.mockClear();
    toast.error.mockClear();
    montar("openai-assinatura");

    // Sem chave a colar: o campo deixa de ser obrigatório e a tela explica o caminho.
    expect(screen.getByLabelText("Chave")).not.toBeRequired();
    expect(screen.getByText(MENSAGEM_DA_ASSINATURA)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));

    // O vazio é aceito (nenhum erro de campo) — e nada é enviado: um POST com
    // chave vazia só gastaria a volta para a rota devolver esta mesma frase.
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(MENSAGEM_DA_ASSINATURA),
    );
    expect(screen.queryByText("Chave muito curta")).not.toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("nos outros provedores a chave continua obrigatória e com o mesmo mínimo", async () => {
    api.post.mockClear();
    montar("anthropic");

    expect(screen.getByLabelText("Chave")).toBeRequired();

    fireEvent.change(screen.getByLabelText("Chave"), { target: { value: "curta" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));

    expect(await screen.findByText("Chave muito curta")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  /**
   * A COMPRA ERRADA ACONTECE AQUI, NÃO NA TELA DE PREÇOS.
   *
   * Quem assina o Google AI Pro ou o Claude Pro chega neste diálogo para
   * "conectar a conta". O aviso tem de aparecer ANTES do campo da chave — é o
   * último instante em que a pessoa ainda pode usar a assinatura para o que ela
   * serve e comprar a chave certa.
   */
  it("no Gemini, diz que a assinatura não se conecta por login e manda colar a chave do AI Studio", () => {
    montar("google");
    expect(screen.getByTestId("aviso-assinatura")).toHaveTextContent(/Google AI Studio/);
  });

  it("no Claude, diz que a Anthropic não permite o login do plano em outro produto", () => {
    montar("anthropic");
    expect(screen.getByTestId("aviso-assinatura")).toHaveTextContent(/Console/);
  });

  it("provedor sem plano de consumidor não ganha aviso nenhum", () => {
    // Aviso em todo provedor ensina a ignorar aviso: OpenRouter não tem plano
    // de consumidor a explicar, e a tela fica quieta.
    montar("openrouter");
    expect(screen.queryByTestId("aviso-assinatura")).not.toBeInTheDocument();
  });
});

it("no funil envia a identidade da aba e pede a releitura sem sair do rascunho", async () => {
  const abaDoFunil = {
    organizacao_da_aba: "11111111-1111-4111-8111-111111111111",
    usuario_da_aba: "22222222-2222-4222-8222-222222222222",
  };
  const aoSalvar = vi.fn();
  api.post.mockReset().mockResolvedValue({ data: { id: "teste" } });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AddCredentialDialog open onOpenChange={vi.fn()} aoSalvar={aoSalvar} abaDoFunil={abaDoFunil} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Chave"), { target: { value: "chave-ficticia" } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar e validar" }));
  await waitFor(() => expect(aoSalvar).toHaveBeenCalledOnce());
  expect(api.post).toHaveBeenCalledWith(
    "/api/v1/ai/credentials",
    expect.objectContaining({ ...abaDoFunil, provider: "anthropic" }),
  );
});
