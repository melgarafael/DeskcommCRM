// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { fetchSemPessoal } from "@/lib/supabase/sem-pessoal";

/**
 * O CLIENTE DE LEITURA DO TOKEN NÃO TRAZ CONTATO PESSOAL.
 *
 * Mede o endereço que sai para o PostgREST, com o SDK de verdade: a lista de tabelas é escrita
 * aqui à mão, e não importada, para que tirar uma tabela do recorte deixe este arquivo vermelho.
 */
vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://abcxyz.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-de-teste",
    SUPABASE_SERVER_URL: "http://kong:8000",
  },
}));

const RECORTADAS: ReadonlyArray<[tabela: string, filtro: string]> = [
  ["contacts", "is_personal"],
  ["crm_leads", "contato_pessoal"],
  ["conversations", "contato_pessoal"],
  ["crm_proposals", "contato_pessoal"],
  ["crm_tasks", "contato_pessoal"],
  ["demandas", "contato_pessoal"],
  ["followup_enrollments", "contato_pessoal"],
  ["cron_jobs", "contato_pessoal"],
  ["crm_lead_activities", "contato_pessoal"],
  ["people", "contato_pessoal"],
];

let pedidos: Array<{ url: URL; metodo: string }>;

beforeEach(() => {
  pedidos = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const pedido = input instanceof Request ? input : null;
      pedidos.push({ url: new URL(pedido?.url ?? String(input)), metodo: init?.method ?? pedido?.method ?? "GET" });
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function marcasDoPedido(): string[] {
  expect(pedidos).toHaveLength(1);
  const { searchParams } = pedidos[0]!.url;
  return ["is_personal", "contato_pessoal"].flatMap((c) => searchParams.getAll(c).map((v) => `${c}=${v}`));
}

describe("cliente de leitura sem contato pessoal", () => {
  it.each(RECORTADAS)("GET e HEAD de %s levam o filtro", async (tabela, coluna) => {
    const db = createAdminClient({ semPessoal: true });
    await db.from(tabela).select("id").eq("organization_id", "org");
    expect(marcasDoPedido()).toEqual([`${coluna}=eq.false`]);
    // O recorte se soma ao que a rota pediu, e o desvio para o endereço interno continua valendo.
    expect(pedidos[0]!.url.searchParams.get("organization_id")).toBe("eq.org");
    expect(pedidos[0]!.url.host).toBe("kong:8000");

    pedidos = [];
    await db.from(tabela).select("id", { count: "exact", head: true });
    expect(pedidos[0]!.metodo).toBe("HEAD");
    expect(marcasDoPedido()).toEqual([`${coluna}=eq.false`]);
  });

  it("pedir só os pessoais devolve a interseção vazia", async () => {
    await createAdminClient({ semPessoal: true }).from("contacts").select("id").eq("is_personal", true);
    expect(marcasDoPedido()).toEqual(["is_personal=eq.true", "is_personal=eq.false"]);
  });

  it.each(RECORTADAS)("escrita em %s segue intacta", async (tabela) => {
    const db = createAdminClient({ semPessoal: true });
    const escritas = [
      () => db.from(tabela).insert({ a: 1 }).select("id"),
      () => db.from(tabela).update({ a: 1 }).eq("id", "x").select("id"),
      () => db.from(tabela).delete().eq("id", "x"),
    ];
    for (const escrita of escritas) {
      pedidos = [];
      await escrita();
      expect(marcasDoPedido()).toEqual([]);
    }
  });

  it("RPC, arquivo e tabela fora da lista seguem intactos", async () => {
    const db = createAdminClient({ semPessoal: true });
    const livres = [
      () => db.rpc("contacts"),
      () => db.rpc("contacts", {}, { get: true }),
      () => db.storage.from("contacts").download("contacts"),
      () => db.from("organizations").select("id"),
      // O horário de contato pessoal continua ocupando a agenda.
      () => db.from("calendar_appointments").select("id"),
    ];
    for (const livre of livres) {
      pedidos = [];
      await livre();
      expect(marcasDoPedido()).toEqual([]);
    }
  });

  it("o cliente comum não é recortado", async () => {
    await createAdminClient().from("contacts").select("id");
    expect(marcasDoPedido()).toEqual([]);
  });

  it("vale para as três formas de pedido do fetch", async () => {
    const base = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response("[]"));
    const f = fetchSemPessoal(base as typeof globalThis.fetch);
    const url = "https://abcxyz.supabase.co/rest/v1/contacts";
    await f(url);
    await f(new URL(url));
    await f(new Request(url));
    const enderecos = base.mock.calls.map(([i]) => (i instanceof Request ? i.url : String(i)));
    expect(enderecos).toEqual(Array(3).fill(`${url}?is_personal=eq.false`));
  });
});
