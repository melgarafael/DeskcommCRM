/**
 * FIGURINHA E VÍDEO BOLINHA NO PASSO — o que a tela oferece e o que ela grava.
 *
 *  (a) anexo WEBP oferece "Figurinha"; vídeo oferece "Vídeo bolinha"; PNG, PDF
 *      e passo sem anexo NÃO mostram a escolha (não há o que mudar);
 *  (b) a escolha já gravada aparece selecionada e sobrevive à edição do texto;
 *  (c) remover o anexo leva a escolha junto: sem arquivo, o passo volta a ser
 *      o de texto puro de antes, sem `enviar_como`.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ActionForm } from "./ActionForm";

vi.mock("@/hooks/inbox/useMessageTemplates", () => ({
  useGruposDeRespostas: () => ({ data: [] }),
  useMessageTemplates: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));
vi.mock("@/hooks/followup/useModelosAprovadosDoFluxo", () => ({
  useModelosAprovadosDoFluxo: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/webhooks/useWebhookSources", () => ({
  usePipelines: () => ({ data: [], isLoading: false, isError: false, isSuccess: true }),
}));
vi.mock("@/components/variaveis/CampoComVariaveis", () => ({
  CampoComVariaveis: ({ id, valor, onChange }: { id: string; valor: string; onChange: (v: string) => void }) => (
    <textarea data-testid={`campo-${id}`} id={id} value={valor} onChange={(e) => onChange(e.target.value)} />
  ),
}));

let onChange: ReturnType<typeof vi.fn>;

function renderizar(config: Record<string, unknown>) {
  return render(
    <ActionForm config={{ mode: "text", body: "Oi", ...config } as never} onChange={onChange as never} />,
  );
}

function ultimaConfig(): Record<string, unknown> {
  return onChange.mock.calls.at(-1)?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  onChange = vi.fn();
});

describe("a escolha aparece só quando o anexo admite", () => {
  it("WEBP oferece figurinha, com a imagem comum como padrão", () => {
    renderizar({ media_url: "https://cdn.exemplo.com/oi.webp" });
    const bloco = screen.getByTestId("action-enviar-como");
    expect(bloco).toHaveTextContent("Como o arquivo aparece no WhatsApp");
    expect(bloco).toHaveTextContent("Imagem comum");
  });

  it("vídeo oferece vídeo bolinha, com o vídeo comum como padrão", () => {
    renderizar({ media_url: "https://cdn.exemplo.com/recado.mp4" });
    expect(screen.getByTestId("action-enviar-como")).toHaveTextContent("Vídeo comum");
  });

  it("PNG, PDF e passo sem anexo não mostram a escolha", () => {
    const { unmount } = renderizar({ media_url: "https://cdn.exemplo.com/oi.png" });
    expect(screen.queryByTestId("action-enviar-como")).toBeNull();
    unmount();
    const pdf = renderizar({ media_url: "https://cdn.exemplo.com/tabela.pdf" });
    expect(screen.queryByTestId("action-enviar-como")).toBeNull();
    pdf.unmount();
    renderizar({});
    expect(screen.queryByTestId("action-enviar-como")).toBeNull();
  });
});

describe("o que a tela grava", () => {
  it("a escolha gravada aparece selecionada e sobrevive à edição do texto", () => {
    renderizar({ media_url: "https://cdn.exemplo.com/oi.webp", enviar_como: "figurinha" });
    expect(screen.getByTestId("action-enviar-como")).toHaveTextContent("Figurinha");

    fireEvent.change(screen.getByTestId("campo-action-body"), { target: { value: "Oi de novo" } });
    expect(ultimaConfig()).toMatchObject({
      mode: "text",
      body: "Oi de novo",
      media_url: "https://cdn.exemplo.com/oi.webp",
      enviar_como: "figurinha",
    });
  });

  it("remover o anexo leva a escolha junto", () => {
    renderizar({ media_url: "https://cdn.exemplo.com/recado.mp4", enviar_como: "nota_de_video" });
    fireEvent.click(screen.getByRole("button", { name: "Remover anexo" }));
    const config = ultimaConfig();
    expect(config).not.toHaveProperty("enviar_como");
    expect(config).not.toHaveProperty("media_url");
    expect(screen.queryByTestId("action-enviar-como")).toBeNull();
  });
});
