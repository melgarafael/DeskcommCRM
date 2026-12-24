/** O cartão da mensagem de encerramento (#7087), em Configurações › Atendimento. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { patch } = vi.hoisted(() => ({ patch: vi.fn(async () => ({})) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { MensagemDeEncerramento } from "@/app/app/settings/atendimento/_mensagemDeEncerramento";

beforeEach(() => patch.mockClear());

describe("MensagemDeEncerramento", () => {
  it("nasce desligada, com a frase de exemplo, e grava o que foi ligado", async () => {
    render(<MensagemDeEncerramento ativo={false} texto={null} podeMudar />);
    const chave = screen.getByRole("switch", { name: "Avisar o cliente ao encerrar" });
    expect(chave).not.toBeChecked();

    fireEvent.click(chave);
    fireEvent.click(screen.getByRole("button", { name: "Salvar mensagem de encerramento" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/settings/mensagem-de-encerramento", {
        ativo: true,
        texto: "Seu atendimento foi finalizado.",
      }),
    );
  });

  it("quem não administra vê, mas não muda", () => {
    render(<MensagemDeEncerramento ativo texto="Até logo!" podeMudar={false} />);
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByLabelText("Mensagem ao encerrar")).toBeDisabled();
  });
});
