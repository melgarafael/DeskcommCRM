import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { contatosQueRecusaramMarketingNaPlataforma } from "./consulta-de-audiencia";

/**
 * QUEM RECUSOU MARKETING NA PLATAFORMA FICA FORA DA CAMPANHA, POR MAIS RECUSAS
 * QUE A ORGANIZAÇÃO TENHA.
 *
 * A leitura usava `.limit(10_000)`, mas o PostgREST corta toda resposta em
 * `max_rows` (1.000, `supabase/config.toml`) sem erro nenhum. Com 2.500 recusas,
 * as 1.500 depois da milésima voltavam a receber campanha.
 *
 * A URL sai do `postgrest-js` de verdade; o PostgREST falso aplica os filtros,
 * a ordem, `offset`/`limit`, o `count=exact` e o corte de `max_rows`.
 */

const ORG = "99999999-9999-4999-8999-999999999999";
const contato = (i: number) => `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`;

interface Destinatario {
  id: string;
  organization_id: string;
  contact_id: string;
  status: string;
  last_error_code: string | null;
  last_error_detail: string | null;
  created_at: string;
}

function recusas(n: number): Destinatario[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${String(i).padStart(8, "0")}-2222-4222-8222-222222222222`,
    organization_id: ORG,
    contact_id: contato(i),
    status: "failed",
    // Os dois formatos do rastro: oficial direto e parceiro.
    last_error_code: i % 2 === 0 ? "131050" : "parceiro_falhou",
    last_error_detail: i % 2 === 0 ? null : "131050 — usuário parou o marketing",
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  }));
}

function eRecusa(l: Destinatario): boolean {
  return l.last_error_code === "131050" || (l.last_error_detail ?? "").startsWith("131050");
}

function clienteFalso(
  linhas: Destinatario[],
  opts: { maxRows?: number; falharNaPagina?: number } = {},
) {
  const maxRows = opts.maxRows ?? 1_000;
  let pedidos = 0;
  const fetchFalso = async (entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    pedidos++;
    const url = new URL(String(entrada));
    const p = url.searchParams;
    if (opts.falharNaPagina === pedidos) {
      return new Response(JSON.stringify({ message: "conexão caiu" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    expect(p.get("or")).toBe("(last_error_code.eq.131050,last_error_detail.like.131050*)");
    const filtradas = linhas
      .filter((l) => `eq.${l.organization_id}` === p.get("organization_id"))
      .filter((l) => `eq.${l.status}` === p.get("status"))
      .filter(eRecusa);
    // Sem `order`, o PostgREST devolve um pedaço arbitrário: aqui, ao contrário.
    const ordem = p.get("order");
    const ordenadas =
      ordem === "created_at.asc,id.asc"
        ? [...filtradas].sort((a, b) => (a.created_at + a.id < b.created_at + b.id ? -1 : 1))
        : [...filtradas].reverse();
    const offset = Number(p.get("offset") ?? 0);
    const limite = Math.min(Number(p.get("limit") ?? Infinity), maxRows);
    const pagina = ordenadas.slice(offset, offset + limite);
    const headers = new Headers({ "content-type": "application/json" });
    const prefer = new Headers(init?.headers).get("prefer") ?? "";
    const total = prefer.includes("count=exact") ? String(ordenadas.length) : "*";
    headers.set("content-range", `${offset}-${offset + pagina.length - 1}/${total}`);
    const select = p.get("select");
    return new Response(
      JSON.stringify(pagina.map((l) => (select === "contact_id" ? { contact_id: l.contact_id } : l))),
      { status: 200, headers },
    );
  };
  const admin = createClient("http://falso.local", "chave-falsa", {
    global: { fetch: fetchFalso },
    auth: { persistSession: false },
  });
  return { admin, pedidos: () => pedidos };
}

describe("recusas de marketing na plataforma além do max_rows", () => {
  it("2.500 recusas com max_rows=1.000: todas as 2.500 ficam fora", async () => {
    const { admin } = clienteFalso(recusas(2_500));
    const fora = await contatosQueRecusaramMarketingNaPlataforma(admin, ORG);
    expect(fora.size).toBe(2_500);
    expect(fora.has(contato(1_000))).toBe(true);
    expect(fora.has(contato(2_499))).toBe(true);
  });

  it("max_rows=500: página curta não encerra a leitura", async () => {
    const { admin } = clienteFalso(recusas(1_200), { maxRows: 500 });
    const fora = await contatosQueRecusaramMarketingNaPlataforma(admin, ORG);
    expect(fora.size).toBe(1_200);
  });

  it("quem falhou por outro motivo não entra na lista", async () => {
    const outras = recusas(3).map((l) => ({ ...l, last_error_code: "131026", last_error_detail: "131026 — x" }));
    const { admin } = clienteFalso([...recusas(2), ...outras.map((l, i) => ({ ...l, contact_id: contato(100 + i) }))]);
    const fora = await contatosQueRecusaramMarketingNaPlataforma(admin, ORG);
    expect([...fora].sort()).toEqual([contato(0), contato(1)]);
  });

  it("erro numa página do meio falha fechado: lança em vez de devolver lista parcial", async () => {
    const { admin, pedidos } = clienteFalso(recusas(2_500), { falharNaPagina: 2 });
    await expect(contatosQueRecusaramMarketingNaPlataforma(admin, ORG)).rejects.toThrow(
      /recusas de marketing na plataforma/,
    );
    expect(pedidos()).toBe(2);
  });
});
