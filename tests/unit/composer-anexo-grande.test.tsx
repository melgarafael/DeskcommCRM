/**
 * (c) A TELA RECUSA ANTES DE SUBIR (#5305).
 *
 * O composer confere o tamanho na ESCOLHA do arquivo, com a mesma régua do
 * servidor (`recusaDeAnexoGrande`): recusar depois do upload é a mentira que a
 * issue pede para não existir — a barra anda, o arquivo sobe e só o envio
 * falha. O caso mede a TELA: sem diálogo de anexo, sem upload, com a frase do
 * dicionário no aviso.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ erro: vi.fn() }));
const uploadMock = vi.fn(async () => ({
  storage_path: "org/conv/out-1.jpg",
  media_mime: "image/jpeg",
  media_size_bytes: 3,
  kind: "image" as const,
}));
const sendMock = vi.fn().mockResolvedValue(undefined);

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: h.erro, message: vi.fn() } }));
vi.mock("@/hooks/inbox/useUploadMedia", () => ({
  useUploadMedia: () => ({ mutateAsync: uploadMock, isPending: false }),
}));
vi.mock("@/hooks/inbox/useSendMessage", () => ({
  useSendMessage: () => ({ mutate: sendMock, mutateAsync: sendMock, isPending: false }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useCapacidadesLigadas: () => [],
  usePermission: () => true,
  usePaisDaOrgAtiva: () => null,
}));

import { Composer } from "@/components/inbox/Composer";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";

const MB = 1024 * 1024;

function renderComposer() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <Composer conversationId="conv-1" />
    </QueryClientProvider>,
  );
}

/**
 * Um `File` do tamanho pedido sem alocar o conteúdo: o jsdom não serializa o
 * arquivo aqui — o composer lê `file.size` e nada mais antes de decidir.
 */
function arquivoDe(tamanho: number, nome = "video.mp4", tipo = "video/mp4"): File {
  const arquivo = new File([new Uint8Array([1, 2, 3])], nome, { type: tipo });
  Object.defineProperty(arquivo, "size", { value: tamanho, configurable: true });
  return arquivo;
}

function escolher(arquivo: File) {
  fireEvent.click(screen.getByRole("button", { name: /anexar/i }));
  const input = document.querySelector('input[accept^="image"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [arquivo] } });
}

describe("Composer: anexo acima de 50 MB", () => {
  beforeEach(() => {
    h.erro.mockClear();
    uploadMock.mockClear();
    sendMock.mockClear();
  });

  it("51 MB é recusado na escolha, com a frase do dicionário e sem upload", async () => {
    renderComposer();
    escolher(arquivoDe(51 * MB));

    expect(h.erro).toHaveBeenCalledWith("O arquivo excede o limite de 50 MB.");
    // Sem prévia: o botão "Enviar" só existe no diálogo de anexo, e ele NÃO abriu.
    expect(screen.queryByRole("button", { name: /^enviar$/i })).not.toBeInTheDocument();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("o teto exato (50 MB) é aceito e abre a prévia", async () => {
    renderComposer();
    escolher(arquivoDe(MAX_MEDIA_BYTES));

    expect(h.erro).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /^enviar$/i })).toBeInTheDocument();
  });

  it("um vídeo de 40 MB não é recusado — o teto de 16 MB do WhatsApp é do ENVIO", async () => {
    renderComposer();
    escolher(arquivoDe(40 * MB));

    expect(h.erro).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: /^enviar$/i })).toBeInTheDocument();
  });
});
