/**
 * O kit de conformidade exercitado por inteiro com um adaptador de mentira que
 * tem tudo (receber, sincronizar paginado pelo `fetch` do caso, disponibilidade
 * e teste de conexão). O universal só recebe, então (d), (e) e o teste de
 * conexão só rodam aqui.
 */
import { describe, expect, it } from "vitest";

import type { ReservaCanonica } from "@/lib/hotelaria/contrato";
import { descreverConformidade } from "@/lib/hotelaria/adaptadores/conformidade";
import type { AdaptadorDePms, ContextoDoAdaptador } from "@/lib/hotelaria/adaptadores/porta";

const PAGINAS = 3;
const POR_PAGINA = 2;
const chamadas: string[] = [];

const ctx: ContextoDoAdaptador = {
  credenciais: { chave: "sintetica" },
  fetch: (async (url: string | URL | Request) => {
    const pagina = Number(new URL(String(url)).searchParams.get("pagina"));
    chamadas.push(String(url));
    const itens = Array.from({ length: POR_PAGINA }, (_, i) => ({ id: `R-${pagina}-${i}` }));
    return new Response(JSON.stringify({ itens, proxima: pagina + 1 < PAGINAS ? pagina + 1 : null }));
  }) as typeof fetch,
  agora: () => new Date("2026-12-10T12:00:00Z"),
  propriedadeId: "propriedade-sintetica",
  mapeamento: {},
};

function reserva(id: string): ReservaCanonica {
  return { id_externo: id, status: "confirmada", chegada: "2026-12-20", saida: "2026-12-23", hospede: { nome: "Pessoa Sintética" } };
}

const completo: AdaptadorDePms = {
  id: "pms_de_mentira",
  nome: "PMS de mentira",
  descricao: "Só para o teste do kit.",
  async receber(_ctx, entrega) {
    const corpo = entrega.corpo as { tipo?: string; id?: unknown } | null;
    if (corpo?.tipo === "ping") return { ignorar: "ping do PMS" };
    if (typeof corpo?.id !== "string") return { ok: false, erros: [{ indice: 0, campo: "id_externo", motivo: "obrigatório" }] };
    return { ok: true, reservas: [reserva(corpo.id)], avisos: [] };
  },
  async *sincronizar(c) {
    let pagina: number | null = 0;
    while (pagina !== null) {
      const r = await c.fetch(`https://pms.sintetico.test/reservas?pagina=${pagina}`);
      const corpo = (await r.json()) as { itens: { id: string }[]; proxima: number | null };
      for (const item of corpo.itens) yield reserva(item.id);
      pagina = corpo.proxima;
    }
  },
  async disponibilidade() {
    return [{ tipo_de_quarto: "Duplo", disponiveis: 3, preco_total_cents: 90000, moeda: "BRL" }];
  },
  async testarConexao() {
    return { ok: false, motivo: "credencial recusada pelo PMS" };
  },
};

descreverConformidade(completo, {
  ctx,
  registrado: false,
  entregasValidas: [{ corpo: { id: "R-1" }, cabecalhos: {} }],
  entregasInvalidas: [{ corpo: { tipo: "ping" }, cabecalhos: {} }, { corpo: { id: 7 }, cabecalhos: {} }],
  consulta: { chegada: "2026-12-20", saida: "2026-12-23", adultos: 2, criancas: 0 },
});

describe("kit de conformidade com o adaptador completo", () => {
  it("a sincronização do kit passou pelo fetch do caso, página a página", () => {
    // Roda depois do (e) acima: o Vitest executa os `it` na ordem do arquivo.
    expect(chamadas.map((u) => new URL(u).searchParams.get("pagina"))).toEqual(["0", "1", "2"]);
  });
});
