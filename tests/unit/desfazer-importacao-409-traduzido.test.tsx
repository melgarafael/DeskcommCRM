/**
 * O 409 DO DESFAZER IMPORTAÇÃO FALA O IDIOMA DA TELA, E O "JÁ DESFEITA" ATUALIZA A LISTA (#6656).
 *
 * A rota devolve a mensagem em português e um código estável em `error.details.codigo`. A tela
 * traduz pelo código, com `t()`: em inglês, "This import has already been undone.", nunca a frase
 * do servidor. E quando o POST volta 409 `ja_desfeito` (outra aba desfez antes), o componente
 * chama `onDesfeita`, para a lista passar a mostrar "Importação desfeita".
 */
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { DesfazerImportacao } from "@/components/crm-b2b/DesfazerImportacao";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

const CONFLITO = {
  ok: false,
  status: 409,
  json: async () => ({
    error: { code: "state_conflict", message: "Esta importação já foi desfeita.", details: { codigo: "ja_desfeito" } },
  }),
};
const PREVIA = {
  ok: true,
  status: 200,
  json: async () => ({ data: { apagaria: { contatos: 1, pessoas: 0, empresas: 0 }, mantidos: [] } }),
};

function montar(locale: string, onDesfeita = vi.fn()) {
  render(
    createElement(IdiomaProvider, {
      locale,
      children: <DesfazerImportacao batchId="b-1" onDesfeita={onDesfeita} />,
    }),
  );
  return onDesfeita;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("409 do desfazer importação", () => {
  it("em inglês, a prévia de um lote já desfeito diz isso em inglês, não a frase do servidor", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => CONFLITO));
    montar("en");
    fireEvent.click(screen.getByRole("button", { name: "Undo import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This import has already been undone.");
    expect(screen.queryByText(/Esta importação/)).toBeNull();
  });

  it("o POST que volta 409 ja_desfeito chama onDesfeita, e a frase sai traduzida", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { method?: string }) => (init?.method === "POST" ? CONFLITO : PREVIA)),
    );
    const onDesfeita = montar("en");
    fireEvent.click(screen.getByRole("button", { name: "Undo import" }));
    await screen.findByText(/Will be removed/);
    const botoes = screen.getAllByRole("button", { name: "Undo import" });
    fireEvent.click(botoes[botoes.length - 1]!);
    await waitFor(() => expect(onDesfeita).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("alert")).toHaveTextContent("This import has already been undone.");
  });

  it("falha que não é 409 diz a verdade da transação: nada foi apagado", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { method?: string }) =>
        init?.method === "POST" ? { ok: false, status: 500, json: async () => ({ error: { code: "internal_error" } }) } : PREVIA,
      ),
    );
    const onDesfeita = montar("pt-BR");
    fireEvent.click(screen.getByRole("button", { name: "Desfazer importação" }));
    await screen.findByText(/Vão sair/);
    const botoes = screen.getAllByRole("button", { name: "Desfazer importação" });
    fireEvent.click(botoes[botoes.length - 1]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível desfazer a importação. Nada foi apagado.");
    expect(onDesfeita).not.toHaveBeenCalled();
  });
});
