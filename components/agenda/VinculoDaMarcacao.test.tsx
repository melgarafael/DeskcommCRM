/**
 * Criar contato SEM sair da marcação.
 *
 * O que esta suíte protege: quem marca horário costuma estar com a pessoa na
 * frente, e ela nem sempre já é contato. Antes deste atalho o fluxo PARAVA aqui
 * — era preciso abandonar a marcação, ir até Contatos, criar, voltar e
 * recomeçar. O termo digitado vira o nome, e o contato volta **selecionado**.
 *
 * O caso 3 é o que mais importa e o mais fácil de quebrar numa refatoração: se
 * `onCriado` deixar de propagar o id, o contato nasce e a marcação continua sem
 * ninguém — sem erro nenhum na tela.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

import { VinculoDaMarcacao } from "./VinculoDaMarcacao";

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (...a: unknown[]) => get(...a) } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

// O diálogo real arrasta formulário, toasts e mutation. Aqui interessa o FIO:
// ele recebe o nome digitado e devolve o contato criado?
vi.mock("@/components/contacts/NewContactDialog", () => ({
  NewContactDialog: ({
    open,
    nomeInicial,
    onCriado,
  }: {
    open: boolean;
    nomeInicial?: string;
    onCriado?: (c: { id: string; name: string }) => void;
  }) =>
    open ? (
      <div>
        <span data-testid="nome-recebido">{nomeInicial}</span>
        <button type="button" onClick={() => onCriado?.({ id: "c-99", name: "Joana Prado" })}>
          simular criação
        </button>
      </div>
    ) : null,
}));

function envolver(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

function responderCom(contacts: Array<{ id: string; name: string }>) {
  get.mockResolvedValue({ data: { contacts, conversations: [] } });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("VinculoDaMarcacao", () => {
  it("oferece criar quando a busca não encontra ninguém", async () => {
    responderCom([]);
    const user = userEvent.setup();
    envolver(<VinculoDaMarcacao contactId="" conversationId="" onChange={vi.fn()} />);

    await user.type(screen.getByLabelText(/Quem será atendido/i), "Joana");

    await waitFor(() => expect(screen.getByRole("button", { name: /Criar/i })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /Joana/ })).toBeInTheDocument();
  });

  it("NÃO oferece criar quando a busca encontra alguém", async () => {
    responderCom([{ id: "c-1", name: "Joana Prado" }]);
    const user = userEvent.setup();
    envolver(<VinculoDaMarcacao contactId="" conversationId="" onChange={vi.fn()} />);

    await user.type(screen.getByLabelText(/Quem será atendido/i), "Joana");

    await waitFor(() => expect(screen.getByRole("option", { name: "Joana Prado" })).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Criar/i })).not.toBeInTheDocument();
  });

  it("leva o nome digitado e devolve o contato JÁ SELECIONADO", async () => {
    responderCom([]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    envolver(<VinculoDaMarcacao contactId="" conversationId="" onChange={onChange} />);

    await user.type(screen.getByLabelText(/Quem será atendido/i), "Joana");
    await waitFor(() => expect(screen.getByRole("button", { name: /Criar/i })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Criar/i }));

    // o que foi digitado chega ao diálogo, para não redigitar
    expect(screen.getByTestId("nome-recebido")).toHaveTextContent("Joana");

    await user.click(screen.getByRole("button", { name: /simular criação/i }));

    // e o contato volta selecionado — é isto que evita procurar o que acabou de criar
    expect(onChange).toHaveBeenCalledWith("c-99", "");
  });

  it("não oferece criar antes de digitar", async () => {
    responderCom([]);
    envolver(<VinculoDaMarcacao contactId="" conversationId="" onChange={vi.fn()} />);

    expect(screen.queryByRole("button", { name: /Criar/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Buscar cliente/i)).not.toBeInTheDocument();
  });

  it("o rótulo aponta para o input que carrega o id do contato", () => {
    responderCom([]);
    envolver(<VinculoDaMarcacao contactId="c-1" conversationId="" onChange={vi.fn()} />);
    expect(screen.getByLabelText(/Quem será atendido/i)).toHaveAttribute("data-contact-id", "c-1");
  });

  it("escolher na lista vincula o contato", async () => {
    responderCom([{ id: "c-1", name: "Joana Prado" }]);
    const onChange = vi.fn();
    const user = userEvent.setup();
    envolver(<VinculoDaMarcacao contactId="" conversationId="" onChange={onChange} />);

    await user.type(screen.getByLabelText(/Quem será atendido/i), "Joana");
    await waitFor(() => expect(screen.getByRole("option", { name: "Joana Prado" })).toBeInTheDocument());
    await user.click(screen.getByRole("option", { name: "Joana Prado" }));

    expect(onChange).toHaveBeenCalledWith("c-1", "");
  });
});

describe("a conversa que veio no link", () => {
  /** A ficha lista `cv-1`; `daConversa` é a resposta de quem pergunta pela conversa do link. */
  function abrirCom(conversationId: string, daConversa: () => Promise<unknown>) {
    get.mockImplementation((url: string) =>
      url.startsWith("/api/v1/conversations/")
        ? daConversa()
        : Promise.resolve({
            data: {
              contacts: [{ id: "c-1", name: "Joana Prado" }],
              conversations: [{ id: "cv-1", created_at: "2026-12-01T12:00:00Z", status: "open" }],
            },
          }),
    );
    const onChange = vi.fn();
    envolver(<VinculoDaMarcacao contactId="c-1" conversationId={conversationId} onChange={onChange} />);
    return onChange;
  }
  const recusa = (status: number) => () => Promise.reject(new ApiError(status, "x", undefined, "req"));
  const perguntou = (id: string) => get.mock.calls.some(([url]) => url === `/api/v1/conversations/${id}`);

  it("fora do alcance: solta a conversa e mantém o contato", async () => {
    const onChange = abrirCom("cv-9", recusa(404));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("c-1", ""));
  });

  it.each([
    ["ao alcance, mas fora do recorte da lista", () => Promise.resolve({ data: { id: "cv-9" } })],
    ["a leitura falhou", recusa(500)],
  ])("%s: continua vinculada", async (_caso, daConversa) => {
    const onChange = abrirCom("cv-9", daConversa);
    await waitFor(() => expect(perguntou("cv-9")).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("já está na lista: nem pergunta", async () => {
    const onChange = abrirCom("cv-1", recusa(404));
    await waitFor(() => expect(screen.getByRole("option", { name: /Conversa 1/ })).toBeInTheDocument());
    expect(perguntou("cv-1")).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
});
