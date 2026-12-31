/**
 * UMA FALHA É "1 TENTATIVA", NO SINGULAR (#7445).
 *
 * A lista de hotéis e o painel do dia diziam "Com falha há 1 tentativas" quando
 * a conexão tinha falhado uma vez só. Com 1 falha, as duas telas usam a frase
 * própria do singular; com 2 ou mais, a frase de sempre.
 *
 * `t` devolve a chave: o texto lido aqui é o português que a tela mostra.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { painelVazio } from "@/lib/hotelaria/painel";

import { PainelDoDiaNaTela } from "../../_components/PainelDoDiaNaTela";
import { EstadoDaConexaoDoHotel } from "./ListaDeHoteis";

afterEach(cleanup);

describe("estado da conexão com falha", () => {
  it("na lista de hotéis, 1 falha usa o singular e 3 falhas o plural", () => {
    const { rerender } = render(
      <EstadoDaConexaoDoHotel hotel={{ estado_da_conexao: "falhando", falhas_seguidas: 1 }} />,
    );
    expect(screen.getByText("Com falha há 1 tentativa")).toBeTruthy();

    rerender(
      <EstadoDaConexaoDoHotel hotel={{ estado_da_conexao: "falhando", falhas_seguidas: 3 }} />,
    );
    expect(screen.getByText("Com falha há 3 tentativas")).toBeTruthy();
  });

  it("no painel do dia, 1 falha usa o singular e 2 falhas o plural", () => {
    const conexao = (propriedade_id: string, falhas_seguidas: number) => ({
      propriedade_id,
      nome: `Hotel ${propriedade_id}`,
      estado: "com_falha" as const,
      falhas_seguidas,
      ultimo_recebimento_em: null,
    });
    render(
      <PainelDoDiaNaTela
        painel={{ ...painelVazio(), conexoes: [conexao("a", 1), conexao("b", 2)] }}
        podeConfigurar={false}
      />,
    );
    expect(screen.getByText("Com falha há 1 tentativa")).toBeTruthy();
    expect(screen.getByText("Com falha há 2 tentativas")).toBeTruthy();
  });
});
