import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/app/inbox" }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/actions/onboarding/dispensarGuiaDeInicio", () => ({
  dispensarGuiaDeInicio: vi.fn(),
}));

import { toast } from "sonner";

import { dispensarGuiaDeInicio } from "@/app/actions/onboarding/dispensarGuiaDeInicio";

import { OcultarGuiaDeInicio } from "./FaixaDaGuiaDeInicio";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const FALHA = "Não foi possível ocultar agora. Tente de novo.";

/**
 * Prova pela tela do #7191, passo 7: a server action respondeu 500 e a página
 * caiu em «Algo deu errado». A chamada da action LANÇA (500, rede caída, ou o
 * `mfaEmDivida()` que lança se o rpc falhar) em vez de devolver `{ok:false}`;
 * dentro do `startTransition`, a rejeição sobe para a error boundary.
 */
describe("Ocultar o guia de primeiros passos", () => {
  it("action que LANÇA mostra o toast de falha e o botão volta a funcionar", async () => {
    vi.mocked(dispensarGuiaDeInicio).mockRejectedValueOnce(new Error("falha simulada"));
    render(<OcultarGuiaDeInicio porExtenso />);

    const botao = screen.getByRole("button", { name: "Não mostrar mais este aviso no topo" });
    fireEvent.click(botao);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(FALHA));
    await waitFor(() => expect(botao).not.toBeDisabled());
  });

  it("action que devolve {ok:false} mostra o mesmo toast", async () => {
    vi.mocked(dispensarGuiaDeInicio).mockResolvedValueOnce({ ok: false });
    render(<OcultarGuiaDeInicio />);

    fireEvent.click(screen.getByRole("button", { name: "Ocultar" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(FALHA));
  });

  it("sucesso não mostra toast de falha", async () => {
    vi.mocked(dispensarGuiaDeInicio).mockResolvedValueOnce({ ok: true });
    render(<OcultarGuiaDeInicio />);
    const botao = screen.getByRole("button", { name: "Ocultar" });

    fireEvent.click(botao);

    await waitFor(() => expect(botao).not.toBeDisabled());
    expect(toast.error).not.toHaveBeenCalled();
  });
});
