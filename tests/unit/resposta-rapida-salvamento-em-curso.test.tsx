import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TemplateFormDialog } from "@/app/app/templates/_components/TemplateFormDialog";
import type { MessageTemplate } from "@/hooks/inbox/useMessageTemplates";

const mocks = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), closed: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { post: mocks.post, patch: mocks.patch } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const TEMPLATE: MessageTemplate = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "Catalogo",
  body: "Veja o modelo",
  shortcut: null,
  owner_user_id: "u1",
  midias: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function abrir(template?: MessageTemplate) {
  function Tela() {
    const [open, setOpen] = useState(true);
    return <TemplateFormDialog open={open} onOpenChange={(next) => {
      mocks.closed(next);
      setOpen(next);
    }} canShare={false} template={template} />;
  }
  render(<QueryClientProvider client={new QueryClient()}><Tela /></QueryClientProvider>);
}

beforeEach(() => {
  mocks.post.mockReset();
  mocks.patch.mockReset();
  mocks.closed.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("quick reply save lifecycle", () => {
  it("allows cancellation before a save starts", async () => {
    const user = userEvent.setup();
    abrir(TEMPLATE);
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.patch).not.toHaveBeenCalled();
    expect(mocks.closed.mock.calls).toEqual([[false]]);
  });

  it("keeps the creation dialog open and prevents editing or submitting again while its uploads finish", async () => {
    const user = userEvent.setup();
    const post = deferred<{ data: MessageTemplate }>();
    const upload = deferred<Response>();
    const fetchMock = vi.fn(() => upload.promise);
    mocks.post.mockReturnValueOnce(post.promise);
    vi.stubGlobal("fetch", fetchMock);
    abrir();
    await user.type(screen.getByLabelText("Título"), TEMPLATE.title);
    await user.type(screen.getByLabelText("Mensagem"), TEMPLATE.body);
    const arquivo = new File([new Uint8Array([1, 2, 3])], "imagem.png", { type: "image/png" });
    await user.upload(document.getElementById("tpl-midias") as HTMLInputElement, arquivo);
    await user.click(screen.getByRole("button", { name: "Criar resposta rápida" }));
    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(mocks.closed).not.toHaveBeenCalled();

    await act(async () => post.resolve({ data: TEMPLATE }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("Mensagem")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Fechar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Criar resposta rápida" })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText("Título").closest("form")!);
    expect(mocks.post).toHaveBeenCalledTimes(1);

    await act(async () => upload.resolve({ ok: true, json: async () => ({ data: { midias: [] } }) } as Response));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.closed.mock.calls).toEqual([[false]]);
  });

  it("releases the edit form after a failed write so the same draft can be retried", async () => {
    const user = userEvent.setup();
    const patch = deferred<{ data: MessageTemplate }>();
    mocks.patch.mockReturnValueOnce(patch.promise).mockResolvedValueOnce({ data: TEMPLATE });
    abrir(TEMPLATE);
    const titulo = screen.getByLabelText("Título");
    await user.clear(titulo);
    await user.type(titulo, "Novo catálogo");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    await user.type(titulo, " que ainda não foi salvo");
    expect(titulo).toHaveValue("Novo catálogo");
    expect(titulo).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled();

    await act(async () => patch.reject(new Error("network interrupted")));
    await waitFor(() => expect(titulo).toBeEnabled());
    expect(titulo).toHaveValue("Novo catálogo");
    expect(mocks.closed).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(2));
    expect(mocks.patch.mock.calls[1]?.[1]).toMatchObject({ title: "Novo catálogo" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
