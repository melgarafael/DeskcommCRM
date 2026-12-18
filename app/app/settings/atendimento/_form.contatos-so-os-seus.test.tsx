import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { AtendimentoForm, type AtendimentoConfig } from "./_form";

/**
 * #4381, saída 2 — a OPÇÃO que esconde os contatos de outros vendedores.
 *
 * A issue começou com um texto que só avisava que Contatos seguiam visíveis
 * (saída 1, PR #4427). Esta fatia entrega a opção em si: uma caixa DESLIGADA de
 * fábrica, oferecida no modo "Só os seus", que grava
 * `settings.crm.esconder_contatos_de_outros_vendedores` pelo PATCH de
 * Distribuição de atendimento. Quem aplica o recorte é a RLS de `contacts`
 * (`fn_contact_scope()`, migration 9696) — este arquivo prende a superfície:
 * a caixa aparece no modo certo, nasce desmarcada e o valor salvo é o que a
 * policy lê.
 */

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  fetcher.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
});

const inicial: AtendimentoConfig = {
  mode: "manual",
  max_retries: 5,
  backoff_seconds: 60,
  visibility_mode: "own",
  esconder_contatos_de_outros_vendedores: false,
  handoff_return_after_minutes: null,
  conversation_stays_with_attendant: false,
  claim_fills_empty_carteira: false,
  distribuir_contato_fornecedor: false,
  manual_reply_silence_minutes: null,
  destino_do_handoff: null,
};

function renderizar(locale: "pt-BR" | "es", initial: AtendimentoConfig = inicial) {
  return render(
    createElement(IdiomaProvider, {
      locale,
      children: createElement(AtendimentoForm, { initial }),
    }),
  );
}

describe("#4381 — opção 'esconder também os contatos de outros vendedores'", () => {
  it("no modo 'Só os seus' a caixa existe e NASCE DESMARCADA", () => {
    renderizar("pt-BR");
    const caixa = screen.getByTestId("esconder-contatos-de-outros-vendedores");
    expect(caixa).toBeInTheDocument();
    expect(caixa.querySelector("input[type=checkbox]")).not.toBeChecked();
  });

  it("fora do modo 'Só os seus' a opção nem é oferecida", () => {
    renderizar("pt-BR", { ...inicial, visibility_mode: "own_and_unassigned" });
    expect(
      screen.queryByTestId("esconder-contatos-de-outros-vendedores"),
    ).not.toBeInTheDocument();
  });

  it("marcar a caixa e salvar grava o valor que a RLS lê", async () => {
    renderizar("pt-BR");
    const caixa = screen
      .getByTestId("esconder-contatos-de-outros-vendedores")
      .querySelector("input[type=checkbox]")!;
    fireEvent.click(caixa);

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    const corpo = JSON.parse(fetcher.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(corpo.esconder_contatos_de_outros_vendedores).toBe(true);
    // A opção não pode trocar o modo em que o admin estava.
    expect(corpo.visibility_mode).toBe("own");
  });

  it("em espanhol a opção sai traduzida, sem cair no português", () => {
    renderizar("es");
    const caixa = screen.getByTestId("esconder-contatos-de-outros-vendedores");
    expect(caixa.textContent).toContain("Ocultar también los contactos de otros vendedores");
    expect(caixa.textContent).not.toContain("Esconder também os contatos de outros vendedores");
  });
});
