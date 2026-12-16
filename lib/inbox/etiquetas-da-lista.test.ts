/**
 * `ordenarEtiquetasDaLista` — a régua do item 2 da #5212, caso a caso.
 *
 * O teste de tela (`components/inbox/ConversationListItem.etiquetas-com-cor.test.tsx`)
 * prova a LIGAÇÃO (o chip pega a cor do provider, o componente chama a régua);
 * este prova a REGRA, sem React: estável, inócua sem cor, e indiferente à caixa
 * da etiqueta.
 */
import { describe, expect, it } from "vitest";

import { ordenarEtiquetasDaLista } from "./etiquetas-da-lista";

const CORES = {
  vip: "#0091ff",
  urgente: "#cf3716",
} as const;

describe("#5212 item 2 — etiquetas com cor vêm antes das sem cor", () => {
  it("separa em dois grupos: coloridas primeiro, na ordem de origem", () => {
    expect(ordenarEtiquetasDaLista(["sem-1", "vip", "sem-2", "urgente"], CORES)).toEqual([
      "vip",
      "urgente",
      "sem-1",
      "sem-2",
    ]);
  });

  it("sem mapa de cores devolve a MESMA lista, na mesma ordem", () => {
    const tags = ["a", "b", "c", "d"];
    expect(ordenarEtiquetasDaLista(tags, {})).toEqual(tags);
  });

  it("a cor é lida pela chave canônica: 'VIP' no contato casa com 'vip' no vocabulário", () => {
    expect(ordenarEtiquetasDaLista(["cinza", "VIP"], CORES)).toEqual(["VIP", "cinza"]);
  });

  it("não muta a entrada", () => {
    const tags = ["sem-1", "vip"];
    ordenarEtiquetasDaLista(tags, CORES);
    expect(tags).toEqual(["sem-1", "vip"]);
  });
});
