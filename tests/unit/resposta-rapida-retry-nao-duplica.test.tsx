/**
 * Resposta rápida com imagem (#2526): o retry depois de uma falha parcial e a
 * remoção de imagem na prévia.
 *
 * O caso (1) nasceu como reprodução na triagem do PR #2704: num template com
 * 2 imagens, a 2ª falhava no upload e o operador clicava Enviar de novo. A 1ª
 * imagem saía DE NOVO, com a legenda — dois envios com o mesmo texto, o que a
 * issue proíbe ("falha no envio da mídia não causa duplicação do texto").
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  falharNaChamada: 0,
  chamadas: 0,
}));

const uploadMock = vi.fn(async ({ file }: { file: File }) => {
  h.chamadas += 1;
  if (h.chamadas === h.falharNaChamada) throw new Error("upload_failed");
  return { storage_path: `org/conv/out-${file.name}`, media_mime: "image/jpeg", media_size_bytes: 3, kind: "image" as const };
});
const sendMock = vi.fn<(payload: { body?: string }) => Promise<void>>().mockResolvedValue(undefined);

vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: uploadMock, isPending: false }),
}));
vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: sendMock, mutateAsync: sendMock, isPending: false }),
}));
vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  // Sem grupo (#3245): a barra e o slash-menu são os de antes dos grupos.
  useGruposDeRespostas: () => ({ data: [] }),
  useMessageTemplates: () => ({
    data: [
      {
        id: "tpl-1",
        title: "Catalogo",
        body: "Veja o modelo",
        shortcut: "cat",
        owner_user_id: null,
        midias: [
          { storage_path: "o/templates/tpl-1/a.jpg", media_mime: "image/jpeg", media_size_bytes: 3 },
          { storage_path: "o/templates/tpl-1/b.jpg", media_mime: "image/jpeg", media_size_bytes: 3 },
        ],
      },
    ],
  }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useCapacidadesLigadas: () => [],
  usePermission: () => true,
  // A escolha de contato do Composer lê o país da organização (o exemplo do telefone); sem organização, o Brasil.
  usePaisDaOrgAtiva: () => null,
}));

import { Composer } from "@/components/inbox/Composer";

async function escolherTemplate() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Composer conversationId="conv-1" />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "/cat" } });
  // O título aparece duas vezes desde a barra de recursos (#2833): no menu do `/`
  // e no botão da barra. Este teste é sobre o `/`, então procura só no menu.
  fireEvent.click(await within(await screen.findByRole("listbox")).findByText("Catalogo"));
  await screen.findByRole("dialog");
}

const enviar = () => fireEvent.click(screen.getByRole("button", { name: /^enviar$/i }));
const corpos = () => sendMock.mock.calls.map(([payload]) => payload.body);
const arquivos = () => uploadMock.mock.calls.map(([v]) => v.file.name);

beforeEach(() => {
  h.chamadas = 0;
  h.falharNaChamada = 0;
  uploadMock.mockClear();
  sendMock.mockClear();
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }),
  })) as never;
});

describe("resposta rápida com imagem — retry e remoção na prévia (#2526)", () => {
  it("(1) a 2ª imagem falha e o operador reenvia: só a 2ª sobe de novo, e SEM a legenda", async () => {
    h.falharNaChamada = 2;
    await escolherTemplate();

    enviar();
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
    expect(corpos()).toEqual(["Veja o modelo"]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    enviar(); // retry
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(arquivos()).toEqual(["a.jpg", "b.jpg", "b.jpg"]);
    expect(corpos()).toEqual(["Veja o modelo", undefined]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("(2) remover a 1ª imagem na prévia: só a 2ª sai, levando a legenda", async () => {
    await escolherTemplate();

    fireEvent.click(screen.getAllByRole("button", { name: /remover imagem/i })[0]!);
    expect(screen.getAllByRole("button", { name: /remover imagem/i })).toHaveLength(1);
    enviar();

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(arquivos()).toEqual(["b.jpg"]);
    expect(corpos()).toEqual(["Veja o modelo"]);
  });

  it("(3) remover todas: a prévia fecha e o texto volta para o campo, sem envio", async () => {
    await escolherTemplate();

    fireEvent.click(screen.getAllByRole("button", { name: /remover imagem/i })[0]!);
    fireEvent.click(screen.getByRole("button", { name: /remover imagem/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Veja o modelo");
    expect(uploadMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });
});
