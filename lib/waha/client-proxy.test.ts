/**
 * #4916 — o proxy de saída chega ao WAHA pela config da sessão, e a instalação
 * SEM proxy continua mandando o corpo de antes, byte a byte.
 *
 * O dublê é o `fetch` global: o que este teste mede é o JSON que sai e o PUT de
 * convergência, não o transporte HTTP (esse tem teste próprio com socket).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProxyRecusadoError, type ProxyDeSaida } from "@/lib/channels/proxy-de-saida";

import { CONVERSAS_IGNORADAS, WahaClient } from "./client";

const sessao = (config: Record<string, unknown> | null = { ignore: CONVERSAS_IGNORADAS }) => ({
  name: "owned",
  status: "WORKING",
  engine: "NOWEB",
  config,
});

function dublar(handlers: {
  post?: (corpo: unknown, url: string) => Response;
  get?: () => Response;
  put?: (corpo: unknown) => Response;
}) {
  const chamadas: { metodo: string; url: string; corpo: unknown }[] = [];
  const fetchFalso = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const metodo = init?.method ?? "GET";
    const corpo = init?.body ? JSON.parse(String(init.body)) : null;
    chamadas.push({ metodo, url: String(url), corpo });
    if (metodo === "POST") return handlers.post?.(corpo, String(url)) ?? new Response(JSON.stringify(sessao()), { status: 201 });
    if (metodo === "PUT") return handlers.put?.(corpo) ?? new Response("{}", { status: 200 });
    return handlers.get?.() ?? new Response(JSON.stringify(sessao()), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchFalso);
  return chamadas;
}

afterEach(() => vi.unstubAllGlobals());

describe("proxy de saída no corpo do WAHA (#4916)", () => {
  it("SEM proxy, o corpo de createSession é byte a byte o de sempre", async () => {
    const chamadas = dublar({});
    const cliente = new WahaClient("http://waha:3000", "chave");
    await cliente.createSession("owned");
    const post = chamadas.find((c) => c.metodo === "POST");
    expect(JSON.stringify(post?.corpo)).toBe(
      JSON.stringify({ name: "owned", start: false, config: { ignore: CONVERSAS_IGNORADAS } }),
    );
    expect(JSON.stringify(post?.corpo)).not.toContain("proxy");
  });

  it("com proxy, ele entra em config.proxy no formato por sessão", async () => {
    const chamadas = dublar({});
    const cliente = new WahaClient("http://waha:3000", "chave");
    await cliente.createSession("owned", {
      proxy: { scheme: "socks5", servidor: "1.1.1.1:1080", usuario: "u", senha: "s" },
    });
    const post = chamadas.find((c) => c.metodo === "POST");
    expect(post?.corpo).toMatchObject({
      config: { proxy: { scheme: "socks5", server: "1.1.1.1:1080", username: "u", password: "s" } },
    });
  });

  it("sessão que já existe recebe o proxy pela convergência (PUT), preservando o resto", async () => {
    const chamadas = dublar({
      post: (_corpo, url) => (url.endsWith("/start")
        ? new Response(JSON.stringify(sessao()), { status: 201 })
        : new Response(JSON.stringify({
            statusCode: 422,
            error: "Unprocessable Entity",
            message: "Session 'owned' already exists. Use PUT to update it.",
          }), { status: 422 })),
      get: () => new Response(JSON.stringify(sessao()), { status: 200 }),
    });
    const cliente = new WahaClient("http://waha:3000", "chave");
    await cliente.startSession("owned", {
      proxy: { scheme: "http", servidor: "8.8.8.8:3128", usuario: null, senha: null },
    });
    const put = chamadas.find((c) => c.metodo === "PUT");
    expect(put?.corpo).toMatchObject({
      name: "owned",
      config: { ignore: expect.objectContaining({ status: true }), proxy: { scheme: "http", server: "8.8.8.8:3128" } },
    });
  });

  it("remover o proxy apaga a chave da config — não manda proxy vazio", async () => {
    const chamadas = dublar({
      get: () => new Response(JSON.stringify(sessao({ ignore: CONVERSAS_IGNORADAS, proxy: { scheme: "http", server: "x:1" } })), { status: 200 }),
    });
    const cliente = new WahaClient("http://waha:3000", "chave");
    await cliente.convergirConfigDaSessao("owned", { proxy: null, forcarProxy: true });
    const put = chamadas.find((c) => c.metodo === "PUT");
    expect(put?.corpo).toMatchObject({ config: { ignore: expect.any(Object) } });
    expect((put?.corpo as { config: Record<string, unknown> }).config).not.toHaveProperty("proxy");
  });

  // O padrão da empresa e o metadata do número têm outros escritores além da
  // rota que confere o destino: a conferência vale onde o proxy entra na sessão.
  const interno: ProxyDeSaida = { scheme: "http", servidor: "10.0.0.9:3128", usuario: null, senha: null };

  it("convergência com proxy de destino interno não reescreve a sessão — nem forçada", async () => {
    const chamadas = dublar({});
    const cliente = new WahaClient("http://waha:3000", "chave");
    expect(await cliente.convergirConfigDaSessao("owned", { proxy: interno, forcarProxy: true })).toBe(false);
    expect(chamadas.filter((c) => c.metodo === "PUT")).toHaveLength(0);
  });

  it("criação com proxy de destino interno é recusada antes do POST", async () => {
    const chamadas = dublar({});
    const cliente = new WahaClient("http://waha:3000", "chave");
    await expect(cliente.createSession("owned", { proxy: interno })).rejects.toBeInstanceOf(ProxyRecusadoError);
    expect(chamadas.filter((c) => c.metodo === "POST")).toHaveLength(0);
  });
});