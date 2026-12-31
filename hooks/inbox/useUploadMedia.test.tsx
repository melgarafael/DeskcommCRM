/**
 * useUploadMedia — a marca `como_documento` viaja no MULTIPART (#6439).
 *
 * O recorte da #6439 restringe a recusa curta ao menu "+ › Documento": o
 * servidor só sabe que o arquivo veio de lá porque o campo vai no corpo do
 * upload, ao lado do `nota_de_voz`. Sem o campo, um .odt escolhido no Documento
 * cairia na allowlist da main e seria recusado com 415.
 */
import * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useUploadMedia } from "./useUploadMedia";

const resposta = {
  storage_path: "org/conv/out-1.odt",
  media_filename: "contrato.odt",
  media_mime: "application/vnd.oasis.opendocument.text",
  media_size_bytes: 3,
  kind: "document",
};

const fetchMock = vi.fn(
  async (_entrada: unknown, _init?: unknown) =>
    ({ ok: true, json: async () => ({ data: resposta }) }) as unknown as Response,
);

function montar() {
  const qc = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return renderHook(() => useUploadMedia(), { wrapper });
}

function formDoPrimeiroEnvio(): FormData {
  const chamada = fetchMock.mock.calls[0];
  expect(chamada, "o upload fez um pedido").toBeTruthy();
  return (chamada![1] as RequestInit).body as FormData;
}

const contrato = () =>
  new File([new Uint8Array([1, 2, 3])], "contrato.odt", {
    type: "application/vnd.oasis.opendocument.text",
  });

describe("useUploadMedia — como_documento (#6439)", () => {
  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("com a marca do Documento, manda como_documento=1 no multipart", async () => {
    const { result } = montar();
    await result.current.mutateAsync({ conversationId: "conv-1", file: contrato(), comoDocumento: true });

    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toBe("/api/v1/conversations/conv-1/media");
    const form = formDoPrimeiroEnvio();
    expect(form.get("como_documento")).toBe("1");
    expect((form.get("file") as File).name).toBe("contrato.odt");
  });

  it("sem a marca, o multipart não leva como_documento", async () => {
    const { result } = montar();
    await result.current.mutateAsync({ conversationId: "conv-1", file: contrato() });

    expect(formDoPrimeiroEnvio().get("como_documento")).toBeNull();
  });

  it("a rota da nota interna recebe a mesma marca", async () => {
    const { result } = montar();
    await result.current.mutateAsync({
      conversationId: "conv-1",
      file: contrato(),
      destino: "nota",
      comoDocumento: true,
    });

    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/v1/conversations/conv-1/notes/media");
    expect(formDoPrimeiroEnvio().get("como_documento")).toBe("1");
  });
});
