/**
 * `aplicarReguaDoAgenteDeVoz` (#6776): a régua única dos dois leitores de
 * agente de voz — canal `voice`, ligado (`is_active = true`), não pausado
 * (`paused_at` nulo) e não arquivado (`archived_at` nulo) — aplicada na mesma
 * ordem pelos dois, para nenhum leitor voltar a esquecer a pausa ou o arquivo.
 *
 * SABOTAGEM: tirar `.is("paused_at", null)` ou `.is("archived_at", null)`
 * deixa o caso correspondente vermelho (e os leitores também reprovam nos
 * testes deles, que usam este mesmo helper).
 */
import { describe, expect, it } from "vitest";

import { aplicarReguaDoAgenteDeVoz } from "./regua-do-agente-de-voz";

type Chamada = [string, string, unknown];

function consultaFalsa(chamadas: Chamada[]) {
  const consulta = {
    eq: (coluna: string, valor: unknown) => {
      chamadas.push(["eq", coluna, valor]);
      return consulta;
    },
    is: (coluna: string, valor: null | boolean) => {
      chamadas.push(["is", coluna, valor]);
      return consulta;
    },
  };
  return consulta;
}

describe("aplicarReguaDoAgenteDeVoz: régua única dos leitores de voz (#6776)", () => {
  it("aplica canal voice, org, ativo, paused_at nulo e archived_at nulo, nessa ordem", () => {
    const chamadas: Chamada[] = [];
    const consulta = consultaFalsa(chamadas);

    const devolvida = aplicarReguaDoAgenteDeVoz(consulta, "org-1");

    expect(devolvida).toBe(consulta);
    expect(chamadas).toEqual([
      ["eq", "organization_id", "org-1"],
      ["eq", "channel", "voice"],
      ["eq", "is_active", true],
      ["is", "paused_at", null],
      ["is", "archived_at", null],
    ]);
  });
});
