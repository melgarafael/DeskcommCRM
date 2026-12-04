import { describe, expect, it } from "vitest";

import { agruparAvisosPorNegocio } from "@/lib/ai/inbox-agrupamento";

/**
 * Issue #5351 — um cliente parado gera aviso de etapa, tarefa de lead parado,
 * tarefa de follow-up e alerta de esperando resposta: quatro linhas do MESMO
 * negócio, e o aviso que pede decisão se perde no meio delas.
 *
 * O agrupamento é de leitura: o grupo guarda as quatro origens inteiras, com os
 * seus ids, para que a tela abra o grupo e trate uma por vez.
 */
const NEGOCIO = "00000000-0000-4000-8000-0000000000a1";
const OUTRO_NEGOCIO = "00000000-0000-4000-8000-0000000000a2";

/** `noUncheckedIndexedAccess` está ligado: o item existe, e o teste diz isso. */
function primeiro<T>(lista: readonly T[]): T {
  const item = lista[0];
  if (item === undefined) throw new Error("esperava ao menos um item na lista");
  return item;
}

function aviso(over: Partial<{
  id: string;
  kind: string;
  severity: "critical" | "warn" | "info";
  ref_kind: string | null;
  ref_id: string | null;
  created_at: string;
  title: string;
}>) {
  return {
    id: over.id ?? "00000000-0000-4000-8000-000000000001",
    kind: over.kind ?? "other",
    severity: over.severity ?? "warn",
    title: over.title ?? "Aviso",
    body: null,
    ref_kind: over.ref_kind === undefined ? "lead" : over.ref_kind,
    ref_id: over.ref_id === undefined ? NEGOCIO : over.ref_id,
    status: "open" as const,
    created_at: over.created_at ?? "2026-11-27T12:00:00.000Z",
  };
}

describe("Central agrupada por negócio", () => {
  it("quatro avisos do mesmo negócio viram um item só, com as quatro origens visíveis", () => {
    const fila = [
      aviso({ id: "i-etapa", kind: "lead_parado_na_etapa", title: "Negócio parado na etapa", severity: "warn" }),
      aviso({ id: "i-tarefa", kind: "tarefa_lead_parado", title: "Tarefa de lead parado", severity: "warn" }),
      aviso({ id: "i-followup", kind: "tarefa_de_followup", title: "Follow-up atrasado", severity: "info" }),
      aviso({ id: "i-espera", kind: "esperando_resposta", title: "Cliente esperando resposta", severity: "critical" }),
    ];

    const itens = agruparAvisosPorNegocio(fila);

    expect(itens).toHaveLength(1);
    expect(primeiro(itens).grupo?.lead_id).toBe(NEGOCIO);
    expect(primeiro(itens).grupo?.total).toBe(4);
    // As origens NÃO são descartadas: as quatro continuam ali, inteiras.
    expect(primeiro(itens).grupo?.origens.map((o) => o.id)).toEqual([
      "i-etapa",
      "i-tarefa",
      "i-followup",
      "i-espera",
    ]);
    expect(primeiro(itens).grupo?.origens.map((o) => o.kind)).toEqual([
      "lead_parado_na_etapa",
      "tarefa_lead_parado",
      "tarefa_de_followup",
      "esperando_resposta",
    ]);
    // A linha do grupo fala pela origem MAIS GRAVE, não pela primeira da fila.
    expect(primeiro(itens).severity).toBe("critical");
    expect(primeiro(itens).id).toBe("i-espera");
  });

  it("negócios diferentes não se juntam", () => {
    const fila = [
      aviso({ id: "a1", kind: "lead_parado_na_etapa" }),
      aviso({ id: "a2", kind: "esperando_resposta" }),
      aviso({ id: "b1", kind: "lead_parado_na_etapa", ref_id: OUTRO_NEGOCIO }),
      aviso({ id: "b2", kind: "esperando_resposta", ref_id: OUTRO_NEGOCIO }),
    ];

    const itens = agruparAvisosPorNegocio(fila);

    expect(itens).toHaveLength(2);
    expect(itens.map((i) => i.grupo?.lead_id)).toEqual([NEGOCIO, OUTRO_NEGOCIO]);
    expect(itens.map((i) => i.grupo?.total)).toEqual([2, 2]);
  });

  it("aviso sem negócio fica solto", () => {
    const fila = [
      aviso({ id: "conversa", kind: "handoff", ref_kind: "conversation", ref_id: "c-1" }),
      aviso({ id: "sem-ref", kind: "outro", ref_kind: null, ref_id: null }),
      aviso({ id: "x1" }),
      aviso({ id: "x2", kind: "esperando_resposta" }),
    ];

    const itens = agruparAvisosPorNegocio(fila);

    expect(itens).toHaveLength(3);
    expect(primeiro(itens).id).toBe("conversa");
    expect(primeiro(itens.slice(1)).id).toBe("sem-ref");
    expect(primeiro(itens).grupo).toBeUndefined();
    expect(primeiro(itens.slice(1)).grupo).toBeUndefined();
    expect(primeiro(itens.slice(2)).grupo?.total).toBe(2);
  });

  it("um aviso só do negócio não vira grupo de um item", () => {
    const itens = agruparAvisosPorNegocio([aviso({ id: "so-um" })]);

    expect(itens).toHaveLength(1);
    expect(primeiro(itens).id).toBe("so-um");
    expect(primeiro(itens).grupo).toBeUndefined();
  });

  it("cada origem do grupo continua tratável: ids distintos, com o seu tipo e título", () => {
    const fila = [
      aviso({ id: "i-1", kind: "lead_parado_na_etapa", title: "Etapa" }),
      aviso({ id: "i-2", kind: "esperando_resposta", title: "Espera" }),
    ];

    const grupo = primeiro(agruparAvisosPorNegocio(fila));

    expect(new Set(grupo.grupo?.origens.map((o) => o.id)).size).toBe(2);
    expect(grupo.grupo?.origens.map((o) => o.status)).toEqual(["open", "open"]);
    expect(grupo.grupo?.origens.map((o) => o.title)).toEqual(["Etapa", "Espera"]);
  });
});