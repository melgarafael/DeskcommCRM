import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ClassificacaoComercial } from "@/components/kanban/ClassificacaoComercial";
import { carregarCatalogo } from "@/lib/i18n/catalogos";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { recusaDoMotivoDoNaoComercial } from "@/lib/leads/elegibilidade-comercial";

/**
 * A RECUSA DO MOTIVO SAI NO IDIOMA ESCOLHIDO (#6763).
 *
 * A frase nasce em `recusaDoMotivoDoNaoComercial` e a tela a mostrava direto,
 * sem `t()`: saía em português em qualquer idioma. O inglês nem tinha as chaves.
 *
 * As frases vêm da régua, e não de uma cópia aqui: mudar o texto ou o limite sem
 * atualizar os catálogos reprova este teste.
 */

const IDIOMAS = ["en", "fr", "es"] as const;
const MOTIVOS = { vazio: "", "com 2 caracteres": "ab", "com 201 caracteres": "a".repeat(201) } as const;

function recusaDe(motivo: string): string {
  const recusa = recusaDoMotivoDoNaoComercial(motivo);
  if (recusa === null) throw new Error("a régua aceitou um motivo que devia recusar");
  return recusa.mensagem;
}

afterEach(cleanup);

describe.each(IDIOMAS)("a recusa do motivo em %s", (idioma) => {
  it.each(Object.entries(MOTIVOS))("motivo %s tem tradução", async (_caso, motivo) => {
    await carregarCatalogo(idioma);
    const frase = recusaDe(motivo);
    const traduzida = traduzir(frase, idioma);
    expect(traduzida.trim()).not.toBe("");
    expect(traduzida, `sem chave em ${idioma}: ${JSON.stringify(frase)}`).not.toBe(frase);
  });

  // O vazio não entra: a tela só mostra a recusa quando há texto digitado.
  it.each([MOTIVOS["com 2 caracteres"], MOTIVOS["com 201 caracteres"]])(
    "a tela mostra a recusa traduzida",
    async (motivo) => {
      const frase = recusaDe(motivo);
      await act(async () => {
        render(
          <QueryClientProvider client={new QueryClient()}>
            <IdiomaProvider locale={idioma}>
              <ClassificacaoComercial
                podeEditar
                lead={{ id: "lead-1", status: "open", nao_comercial_em: null, nao_comercial_motivo: null }}
              />
            </IdiomaProvider>
          </QueryClientProvider>,
        );
        await carregarCatalogo(idioma);
      });
      fireEvent.click(screen.getByRole("button", { name: traduzir("Classificar como não comercial", idioma) }));
      fireEvent.change(screen.getByRole("textbox"), { target: { value: motivo } });

      const naTela = screen.getByRole("status").textContent;
      expect(naTela).toBe(traduzir(frase, idioma));
      expect(naTela).not.toBe(frase);
    },
  );
});
