import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoricoCanvas } from "./useHistoricoCanvas";
import type { MensagemGerencial } from "./AssistenteHistorico";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

function montar(id: string) {
  return renderHook(
    ({ recurso }) => {
      const [mensagens, setMensagens] = useState<MensagemGerencial[]>([]);
      return {
        mensagens,
        setMensagens,
        ...useHistoricoCanvas("followup", recurso, mensagens, setMensagens),
      };
    },
    { initialProps: { recurso: id } },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ data: { messages: [], expires_at: null } });
  api.put.mockResolvedValue({
    data: { expires_at: new Date(Date.now() + 86400000).toISOString() },
  });
  api.delete.mockResolvedValue({ data: { cleared: true } });
});

describe("histórico por recurso do canvas", () => {
  it("carregar uma conversa não escreve nem apaga registros", async () => {
    api.get.mockResolvedValue({
      data: { messages: [{ role: "user", content: "Olá" }], expires_at: null },
    });
    const hook = montar("a");
    await waitFor(() => expect(hook.result.current.pronto).toBe(true));
    expect(hook.result.current.mensagens).toEqual([{ role: "user", content: "Olá" }]);
    expect(api.put).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });

  it("ignora uma leitura atrasada depois de trocar de recurso", async () => {
    let resolver!: (v: unknown) => void;
    api.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolver = resolve;
        }),
    );
    const hook = montar("a");
    hook.rerender({ recurso: "b" });
    await waitFor(() => expect(hook.result.current.pronto).toBe(true));
    await act(async () =>
      resolver({
        data: { messages: [{ role: "user", content: "Recurso anterior" }], expires_at: null },
      }),
    );
    expect(hook.result.current.mensagens).toEqual([]);
    expect(api.put).not.toHaveBeenCalled();
  });

  it("salva a mudança no recurso atual e mostra uma falha de persistência", async () => {
    api.put.mockRejectedValueOnce(new Error("indisponível"));
    const hook = montar("a");
    await waitFor(() => expect(hook.result.current.pronto).toBe(true));
    act(() => hook.result.current.setMensagens([{ role: "user", content: "Editar" }]));
    await waitFor(() => expect(hook.result.current.erroHistorico).toBeTruthy());
    expect(api.put).toHaveBeenCalledWith("/api/v1/assistente-gerencial/historico/followup/a", {
      messages: [{ role: "user", content: "Editar" }],
    });
    expect(hook.result.current.mensagens).toHaveLength(1);
  });
});

describe("recuperação sem perder mensagens", () => {
  it("permite repetir a leitura após falha, sem gravar um histórico vazio", async () => {
    api.get.mockRejectedValueOnce(new Error("indisponível"));
    const hook = montar("a");
    await waitFor(() => expect(hook.result.current.erroHistorico).toBeTruthy());
    expect(hook.result.current.pronto).toBe(false);
    api.get.mockResolvedValueOnce({
      data: { messages: [{ role: "user", content: "Anterior" }], expires_at: null },
    });
    act(() => hook.result.current.tentarNovamente());
    await waitFor(() => expect(hook.result.current.pronto).toBe(true));
    expect(hook.result.current.mensagens).toEqual([{ role: "user", content: "Anterior" }]);
    expect(api.put).not.toHaveBeenCalled();
    expect(api.delete).not.toHaveBeenCalled();
  });
  it("repete só a escrita quando a conversa já foi carregada", async () => {
    api.put.mockRejectedValueOnce(new Error("indisponível"));
    const hook = montar("a");
    await waitFor(() => expect(hook.result.current.pronto).toBe(true));
    act(() => hook.result.current.setMensagens([{ role: "user", content: "Preservar" }]));
    await waitFor(() => expect(hook.result.current.erroHistorico).toBeTruthy());
    act(() => hook.result.current.tentarNovamente());
    await waitFor(() => expect(hook.result.current.erroHistorico).toBeNull());
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(hook.result.current.mensagens[0]?.content).toBe("Preservar");
  });
});
