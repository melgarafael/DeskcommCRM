import "server-only";
import { z } from "zod";
import { NextRequest } from "next/server";
import type { Sessao } from "./acesso";
const moeda = z.string().regex(/^[A-Z]{3}$/);
const n = z.number().int().nonnegative();
const totais = z.object({
  entradas_cents: n,
  saidas_cents: n,
  saldo_cents: z.number().int(),
  comandas_finalizadas: n,
  comandas_estornadas: n,
});
export const financeiro = totais.extend({
  de: z.iso.date(),
  ate: z.iso.date(),
  por_moeda: z.record(moeda, totais).optional(),
});
export const comercial = z.object({
  moeda,
  vendas: n,
  vendido_centavos: z.number().int(),
  vendas_sem_valor: n,
  negocios_ganhos: n,
  perdidos: n,
  origens: z.object({ registradas: n, ganhos_sem_registro: n }),
  excluidos: z.object({ outra_moeda: n }),
  truncado: z.boolean(),
});
export async function resumoDoPeriodo(
  c: Sessao,
  area: "vendas_do_mes" | "faturamento_do_mes",
  de: string,
  ate: string,
) {
  const vendas = area === "vendas_do_mes";
  const api = vendas
    ? await import("@/app/api/v1/reports/painel-de-vendas/route")
    : await import("@/app/api/v1/reports/financeiro/route");
  const path = vendas ? "painel-de-vendas" : "financeiro";
  const url = new URL("http://localhost/api/v1/reports/" + path);
  url.searchParams.set("de", de);
  url.searchParams.set("ate", ate);
  const resp = await api.GET(
    new NextRequest(url, {
      headers: { "X-Expected-Organization-Id": c.org, "x-request-id": c.requestId },
    }),
  );
  if (!resp.ok) return null;
  const { data } = await resp.json();
  if (vendas) return { de, ate, ...comercial.parse(data) };
  const dados = financeiro.parse(data);
  if (dados.de !== de || dados.ate !== ate) return null;
  return dados.por_moeda && Object.keys(dados.por_moeda).length
    ? { de, ate, por_moeda: dados.por_moeda }
    : { ...dados, moeda: "nao_informada" };
}
