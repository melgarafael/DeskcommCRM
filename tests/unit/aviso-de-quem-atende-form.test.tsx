/** O cartão do aviso de quem vai atender (#7065), em Configurações › Atendimento. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { patch } = vi.hoisted(() => ({ patch: vi.fn(async () => ({})) }));
vi.mock("@/lib/api/client", () => ({ apiClient: { patch } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AvisoDeQuemAtende } from "@/app/app/settings/atendimento/_avisoDeQuemAtende";

beforeEach(() => patch.mockClear());

describe("AvisoDeQuemAtende", () => {
  it("nasce desligado, com a frase de exemplo, e grava o que foi ligado", async () => {
    render(<AvisoDeQuemAtende ativo={false} texto={null} podeMudar />);
    const caixa = screen.getByRole("checkbox", { name: "Avisar o cliente quem vai atender" });
    expect(caixa).not.toBeChecked();
    expect(screen.getByLabelText("Texto do aviso")).toHaveValue("Você será atendido por {{atendente}}.");

    fireEvent.click(caixa);
    fireEvent.click(screen.getByRole("button", { name: "Salvar aviso" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("/api/v1/settings/aviso-de-quem-atende", {
        ativo: true,
        texto: "Você será atendido por {{atendente}}.",
      }),
    );
  });

  it("sem {{atendente}} no texto, não deixa salvar", () => {
    render(<AvisoDeQuemAtende ativo texto="Oi, sou {{atendente}}" podeMudar />);
    fireEvent.change(screen.getByLabelText("Texto do aviso"), { target: { value: "Oi!" } });
    expect(screen.getByRole("button", { name: "Salvar aviso" })).toBeDisabled();
  });

  it("⭐ quem não administra a empresa vê o cartão travado e o porquê", () => {
    render(<AvisoDeQuemAtende ativo={false} texto={null} podeMudar={false} />);
    expect(screen.getByText("Só um administrador da organização pode mudar esta opção.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Avisar o cliente quem vai atender" })).toBeDisabled();
    expect(screen.getByLabelText("Texto do aviso")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Salvar aviso" })).toBeDisabled();
  });
});
