import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * A SONDA DO BANCO NÃO PODE DEIXAR ERRO NO LOG DO POSTGRES (#7040).
 *
 * ─── O que estava acontecendo ───────────────────────────────────────────────
 *
 * A sonda perguntava a `organizations`: a política `orgs_select` chama
 * `fn_user_org_ids()`, e a 0108 tira de `anon` o EXECUTE dessa função de
 * propósito. O papel anônimo caía no `permission denied` 42501 a cada consulta
 * — o PostgREST respondia 401/403 e a sonda tratava como banco no ar, mas o
 * log do Postgres acumulava o erro (dois monitores de 5 minutos, ~24 por hora).
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 * A pergunta vai à `fn_health_ping()` (migration 7040) e a leitura antiga de
 * `organizations` NÃO acontece numa instalação em dia — é ela que deixava o
 * erro no log. E o socorro é PRECISO: só o 404 PGRST202 (função que ainda não
 * chegou) reabre a pergunta antiga; outro 404 — um proxy respondendo no lugar
 * do PostgREST — segue crua para a classificação, como antes.
 */

const SEGREDO = "segredo-interno-de-teste-com-tamanho-suficiente";

const URL_DO_BANCO = "https://projeto-do-cliente.supabase.co";
const URL_RPC = `${URL_DO_BANCO}/rest/v1/rpc/fn_health_ping`;
const URL_ORGANIZACOES = `${URL_DO_BANCO}/rest/v1/organizations?select=id&limit=1`;

function pedido(): NextRequest {
  return new NextRequest("https://crm.exemplo.com.br/api/v1/health");
}

function comEnv() {
  vi.doMock("@/lib/env", () => ({
    env: {
      NEXT_PUBLIC_SUPABASE_URL: URL_DO_BANCO,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "chave-anonima-de-teste",
      SUPABASE_SERVICE_ROLE_KEY: "chave-de-teste",
      UPSTASH_REDIS_REST_URL: "https://fila-do-cliente.exemplo",
      UPSTASH_REDIS_REST_TOKEN: "token-de-teste",
      INTERNAL_CRON_SECRET: SEGREDO,
      INTERNAL_SECRET: "",
    },
  }));
}

function resposta(status: number, corpo: string): Response {
  return new Response(corpo, { status, headers: { "content-type": "application/json" } });
}

/** O PING do PostgREST para quem vigia o log: o 42501 tem de sumir da origem. */
describe("GET /api/v1/health — a sonda do banco pergunta à fn_health_ping", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/env");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("⭐ instalação em dia: o 200 da função basta, e `organizations` NÃO é consultada", async () => {
    comEnv();
    const { GET } = await import("@/app/api/v1/health/route");

    const chamadas: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (alvo: RequestInfo | URL) => {
      const url = String(alvo);
      chamadas.push(url);
      if (url === URL_RPC) return resposta(200, "true");
      if (url.startsWith("https://fila-do-cliente.exemplo")) return resposta(200, '{"result":"OK"}');
      throw new Error(`endereço inesperado no teste: ${url}`);
    });

    const { data } = await (await GET(pedido())).json();

    expect(data.checks.supabase.status).toBe("ok");
    // A leitura que atravessava a política `orgs_select` (e o 42501 dela) não
    // acontece mais: a função responde sozinha.
    expect(chamadas.filter((url) => url === URL_ORGANIZACOES)).toEqual([]);
  });

  it("instalação sem a migration: 404 PGRST202 reabre a pergunta antiga e o banco segue no ar", async () => {
    comEnv();
    const { GET } = await import("@/app/api/v1/health/route");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (alvo: RequestInfo | URL) => {
      const url = String(alvo);
      if (url === URL_RPC) {
        return resposta(404, JSON.stringify({ code: "PGRST202", message: "Could not find the function public.fn_health_ping" }));
      }
      if (url === URL_ORGANIZACOES) return resposta(401, '{"message":"permission denied"}');
      if (url.startsWith("https://fila-do-cliente.exemplo")) return resposta(200, '{"result":"OK"}');
      throw new Error(`endereço inesperado no teste: ${url}`);
    });

    const { data } = await (await GET(pedido())).json();

    // O contrato de antes vale no intervalo sem SQL: 401 é PostgREST no ar.
    expect(data.checks.supabase.status).toBe("ok");
  });

  it("404 que não é função ausente NÃO vira segunda pergunta: a resposta crua é classificada", async () => {
    comEnv();
    const { GET } = await import("@/app/api/v1/health/route");

    const chamadas: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (alvo: RequestInfo | URL) => {
      const url = String(alvo);
      chamadas.push(url);
      if (url === URL_RPC) return resposta(404, "<html>tela de um proxy</html>");
      if (url.startsWith("https://fila-do-cliente.exemplo")) return resposta(200, '{"result":"OK"}');
      throw new Error(`endereço inesperado no teste: ${url}`);
    });

    const { data } = await (await GET(pedido())).json();

    expect(data.checks.supabase.status).toBe("down");
    // O texto público é redigido (`semAlvo`); o que importa é o down e a
    // segunda pergunta que NÃO aconteceu.
    expect(data.checks.supabase.error).toBe("erro_ao_consultar");
    expect(chamadas.filter((url) => url === URL_ORGANIZACOES)).toEqual([]);
  });
});
