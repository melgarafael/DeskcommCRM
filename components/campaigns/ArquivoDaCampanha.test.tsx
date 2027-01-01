/**
 * Regressão (#6888): `ArquivoDaCampanha` usa dropzone compacta (clique e
 * arraste), mostra miniatura/ícone com tipo e tamanho, e oferece Trocar e
 * Remover — sem expor o `<input type="file">` cru.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ArquivoDaCampanha } from "./ArquivoDaCampanha";

const ORG = "11111111-1111-4111-8111-111111111111";
const MIDIA_PNG = {
  storage_path: `${ORG}/campaigns/22222222-2222-4222-8222-222222222222.png`,
  media_mime: "image/png",
  media_size_bytes: 2_153_190,
};
const MIDIA_PDF = {
  storage_path: `${ORG}/campaigns/33333333-3333-4333-8333-333333333333.pdf`,
  media_mime: "application/pdf",
  media_size_bytes: 512_000,
};

describe("ArquivoDaCampanha — dropzone e prévia (#6888)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          data: { midia: MIDIA_PNG, nome: "natal-2026.png" },
        }),
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renderiza dropzone com botão Escolher arquivo e input acessível oculto", () => {
    render(<ArquivoDaCampanha valor={undefined} onChange={vi.fn()} />);

    expect(screen.getByText("Arraste o arquivo aqui ou clique para escolher")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Escolher arquivo" })).toBeTruthy();
    const input = screen.getByLabelText("Enviar um arquivo do computador") as HTMLInputElement;
    expect(input.type).toBe("file");
    expect(input.className).toContain("sr-only");
  });

  it("teclado: nenhum controle dentro de outro e o input escondido fora do Tab (#6890)", () => {
    render(<ArquivoDaCampanha valor={undefined} onChange={vi.fn()} />);

    // nested-interactive (axe): um role=button com outro botão dentro.
    for (const botao of screen.getAllByRole("button")) {
      expect(botao.querySelector('button, [role="button"]')).toBeNull();
    }
    // O foco do Tab não pode parar num elemento invisível.
    const input = screen.getByLabelText("Enviar um arquivo do computador");
    expect(input).toHaveAttribute("tabindex", "-1");
    // O caminho do teclado é o botão visível, e ele diz de que campo é.
    expect(screen.getByRole("button", { name: "Escolher arquivo" })).toHaveAccessibleDescription(
      "Imagem, vídeo ou PDF (opcional)",
    );
  });

  it("envia arquivo ao soltar na dropzone e notifica onChange", async () => {
    const onChange = vi.fn();
    render(<ArquivoDaCampanha valor={undefined} onChange={onChange} />);

    const dropzone = screen.getByTestId("dropzone-da-campanha");
    const file = new File([new Uint8Array([1, 2, 3])], "natal-2026.png", { type: "image/png" });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(MIDIA_PNG);
    });
    expect(global.fetch).toHaveBeenCalledWith(
      "/api/v1/campaigns/midia",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("exibe miniatura salva, botões Trocar e Remover e limpa ao remover", () => {
    const onChange = vi.fn();
    render(
      <ArquivoDaCampanha
        valor={MIDIA_PNG}
        urlInicial="https://storage.local/signed/natal.png"
        onChange={onChange}
      />,
    );

    const img = screen.getByRole("img", { name: "Mídia anexada" }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("https://storage.local/signed/natal.png");
    expect(screen.getByRole("button", { name: "Trocar" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remover a mídia" }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it("exibe ícone e tipo sem <img> quando o anexo é PDF", () => {
    render(
      <ArquivoDaCampanha
        valor={MIDIA_PDF}
        urlInicial="https://storage.local/signed/catalogo.pdf"
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText(/PDF ·/)).toBeTruthy();
  });
});
