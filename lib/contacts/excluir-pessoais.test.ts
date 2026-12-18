import { describe, expect, it } from "vitest";

import { excluirContatosPessoais } from "@/lib/contacts/excluir-pessoais";

/**
 * A RÉGUA ÚNICA DE "ESCONDER O PESSOAL SEM SUMIR COM O SEM-CONTATO" (#6013).
 *
 * ─── SABOTAGEM (prova no CI) ───────────────────────────────────────────────
 * - Trocar o `or` por `not("contact_id", "in", …)`: a linha de `contact_id`
 *   nulo some e o caso "chamada sem contato continua" cai.
 * - Esquecer o `contact_id.is.null` do `or`: mesmo vermelho.
 * - Devolver filtro com lista vazia (`in ()`): o caso "sem pessoais é no-op"
 *   cai — e a tela responderia 500 só porque ninguém foi marcado.
 * Linha para reverter: `lib/contacts/excluir-pessoais.ts`.
 */

/**
 * Dublê que aplica a expressão como o POSTGRES aplica, não como o string
 * parece: `NULL NOT IN (...)` é NULL (descarta a linha) e
 * `is null OR not in (...)` mantém o sem-contato. Um dublê que só registra a
 * string deixaria o defeito passar.
 */
function consultaFalsa(linhas: readonly { contact_id: string | null }[]) {
  const chamadas: string[] = [];
  const filtros: Array<(r: { contact_id: string | null }) => boolean> = [];
  const q = {
    or(expr: string) {
      chamadas.push(expr);
      const semContato = expr.includes("contact_id.is.null");
      const m = expr.match(/contact_id\.not\.in\.\(([^)]*)\)/);
      const ids = new Set((m?.[1] ?? "").split(",").filter(Boolean));
      filtros.push((r) => !ids.has(String(r.contact_id)) && (r.contact_id != null || semContato));
      return q;
    },
    not(_col: string, _op: string, valor: string) {
      chamadas.push(`NOT ${valor}`);
      const ids = new Set(valor.replace(/[()]/g, "").split(",").filter(Boolean));
      filtros.push((r) => r.contact_id != null && !ids.has(String(r.contact_id)));
      return q;
    },
    resultado() {
      return linhas.filter((r) => filtros.every((f) => f(r)));
    },
    chamadas,
  };
  return q;
}

const PESSOAL = "pessoal-1";
const NORMAL = "normal-1";

describe("excluirContatosPessoais — a régua que mantém o sem-contato", () => {
  it("com 1 pessoal: esconde o pessoal e MANTÉM a linha sem contato", () => {
    const linhas = [{ contact_id: PESSOAL }, { contact_id: NORMAL }, { contact_id: null }];
    const q = consultaFalsa(linhas);
    const depois = excluirContatosPessoais(q, [PESSOAL]).resultado();
    expect(depois).toEqual([{ contact_id: NORMAL }, { contact_id: null }]);
  });

  it("o filtro emitido é o `or` que preserva o nulo — nunca o `not in` puro", () => {
    const q = consultaFalsa([]);
    excluirContatosPessoais(q, [PESSOAL, "pessoal-2"]);
    expect(q.chamadas).toEqual([`contact_id.is.null,contact_id.not.in.(${PESSOAL},pessoal-2)`]);
  });

  it("com VÁRIOS pessoais: todos somem, o sem-contato e o normal ficam", () => {
    const linhas = [
      { contact_id: PESSOAL },
      { contact_id: "pessoal-2" },
      { contact_id: NORMAL },
      { contact_id: null },
    ];
    const q = consultaFalsa(linhas);
    const depois = excluirContatosPessoais(q, [PESSOAL, "pessoal-2"]).resultado();
    expect(depois).toEqual([{ contact_id: NORMAL }, { contact_id: null }]);
  });

  it("organização SEM pessoal: nenhum filtro, resultado idêntico ao de hoje", () => {
    const linhas = [{ contact_id: NORMAL }, { contact_id: null }, { contact_id: "outro" }];
    const q = consultaFalsa(linhas);
    const depois = excluirContatosPessoais(q, []).resultado();
    expect(depois).toEqual(linhas);
    // Nem expressão vazia (`in ()` é SQL inválido no PostgREST): nada é emitido.
    expect(q.chamadas).toEqual([]);
  });

  it("devolve a MESMA consulta quando não há pessoais (encadeável)", () => {
    const q = consultaFalsa([]);
    expect(excluirContatosPessoais(q, [])).toBe(q);
  });
});
