import { describe, expect, it } from "vitest";

import {
  donoDoFiltro,
  filtrosDaLista,
  filtrosDaListaParaQuadro,
  lerFiltrosDaLista,
  paramsDosFiltrosDaLista,
} from "@/lib/kanban/filtros-da-lista";

/**
 * A regra que traduz a barra de filtros do funil para a consulta da Lista
 * (#3172, fatia 2). A tela e a rota usam ESTE módulo dos dois lados, então a
 * ida (`paramsDosFiltrosDaLista`) e a volta (`lerFiltrosDaLista`) têm de
 * concordar — é o caso de ida-e-volta abaixo.
 */
const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENTE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("filtrosDaLista", () => {
  it("leva todos os filtros ativos da barra; \"Todos\" vira ausência", () => {
    expect(
      filtrosDaLista(
        {
          owner: ANA,
          status: "lost",
          search: "  FR M/17  ",
          tag: ["vip", "urgente", "vip"],
          tagMode: "ou",
          overdueOnly: true,
          lostReason: "Preço",
          lostCategory: "Comercial",
        },
        "2026-06-15",
      ),
    ).toEqual({
      owner: ANA,
      status: "lost",
      search: "FR M/17",
      tag: ["vip", "urgente"],
      tagMode: "ou",
      overdueOnly: true,
      hoje: "2026-06-15",
      lostReason: "Preço",
      lostCategory: "Comercial",
    });
    expect(filtrosDaLista({ owner: "any", status: "all" })).toEqual({});
    expect(filtrosDaLista({ tag: ["vip"], tagMode: "ou" })).toEqual({ tag: ["vip"] });
  });
});

describe("paramsDosFiltrosDaLista", () => {
  it("ordem FIXA — é a identidade do filtro na chave de cache", () => {
    expect(paramsDosFiltrosDaLista({ status: "won", owner: ANA })).toBe(`owner=${ANA}&status=won`);
    expect(
      paramsDosFiltrosDaLista({
        lostCategory: "Risco",
        lostReason: "Preço",
        overdueOnly: true,
        hoje: "2026-06-15",
        tagMode: "ou",
        tag: ["vip", "solar"],
        search: "TD-001",
        status: "won",
        owner: ANA,
      }),
    ).toBe(
      `owner=${ANA}&status=won&q=TD-001&tag=vip&tag=solar&modo=ou&overdue=1&hoje=2026-06-15&motivo=Pre%C3%A7o&categoria=Risco`,
    );
    expect(paramsDosFiltrosDaLista({})).toBe("");
  });

  it("ida e volta: o que a tela escreve é o que a rota lê", () => {
    for (const f of [
      { owner: ANA },
      { owner: `agent:${AGENTE}`, status: "open" as const },
      { owner: "unassigned", status: "lost" as const },
      { owner: `agent:${AGENTE}`, status: "open" as const, search: "maria" },
      { owner: "unassigned", status: "lost" as const, lostReason: "Preço", lostCategory: "Risco" },
      { tag: ["vip", "solar"], tagMode: "ou" as const },
      { tag: ["vip"] },
      { overdueOnly: true, hoje: "2026-06-15" },
      { search: "maria", lead: ANA },
    ]) {
      const lido = lerFiltrosDaLista(new URLSearchParams(paramsDosFiltrosDaLista(f)));
      expect(lido).toEqual({ ok: true, filtros: f });
    }
  });
});

describe("filtrosDaListaParaQuadro", () => {
  it("traduz os filtros da Lista para o formato do applyFilters", () => {
    expect(
      filtrosDaListaParaQuadro({
        owner: ANA,
        search: "TD-001",
        tag: ["vip", "solar"],
        tagMode: "ou",
        overdueOnly: true,
        lostReason: "Preço",
        lostCategory: "Comercial",
      }),
    ).toEqual({
      owner: ANA,
      status: "all",
      search: "TD-001",
      tag: ["vip", "solar"],
      tagMode: "ou",
      overdueOnly: true,
      lostReason: "Preço",
      lostCategory: "Comercial",
    });
  });
});

describe("donoDoFiltro", () => {
  it("pessoa, agente e ninguém viram a coluna certa", () => {
    expect(donoDoFiltro(ANA)).toEqual({ coluna: "owner_user_id", id: ANA });
    expect(donoDoFiltro(`agent:${AGENTE}`)).toEqual({ coluna: "owner_agent_id", id: AGENTE });
    expect(donoDoFiltro("unassigned")).toBe("ninguem");
  });
});

describe("lerFiltrosDaLista", () => {
  it("`lead` que não é id é ignorado, como no Quadro", () => {
    expect(lerFiltrosDaLista(new URLSearchParams("lead=abc"))).toEqual({ ok: true, filtros: {} });
    expect(lerFiltrosDaLista(new URLSearchParams(`lead=${ANA}`))).toEqual({
      ok: true,
      filtros: { lead: ANA },
    });
  });

  it("valor desconhecido é erro, com o campo — nunca \"sem filtro\"", () => {
    expect(lerFiltrosDaLista(new URLSearchParams("owner=vania"))).toEqual({ ok: false, campo: "owner" });
    expect(lerFiltrosDaLista(new URLSearchParams("owner=agent:"))).toEqual({ ok: false, campo: "owner" });
    expect(lerFiltrosDaLista(new URLSearchParams("status=archived"))).toEqual({ ok: false, campo: "status" });
    expect(lerFiltrosDaLista(new URLSearchParams("modo=xor"))).toEqual({ ok: false, campo: "modo" });
    expect(lerFiltrosDaLista(new URLSearchParams("overdue=sim"))).toEqual({ ok: false, campo: "overdue" });
    expect(lerFiltrosDaLista(new URLSearchParams("overdue=1&hoje=2026-02-30"))).toEqual({
      ok: false,
      campo: "hoje",
    });
    const muitasTags = new URLSearchParams();
    for (let i = 0; i < 21; i++) muitasTags.append("tag", `t${i}`);
    expect(lerFiltrosDaLista(muitasTags)).toEqual({ ok: false, campo: "tag" });
  });
});
