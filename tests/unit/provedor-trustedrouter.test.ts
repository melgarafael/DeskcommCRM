/**
 * A TrustedRouter É PROVEDOR DE PRIMEIRA CLASSE, é AGREGADOR, e a chave só vai
 * para `api.trustedrouter.com`.
 *
 * Mesmo formato de `provedor-requesty.test.ts`: `provedores-x-registry.test.ts`
 * casa a lista com o registry genérico, e ESTE arquivo prende o caso concreto.
 * A diferença para a Requesty é o endpoint FIXO: sem base URL própria, a chave
 * (Bearer) nunca sai para outro host, nem quando o servidor responde redirect.
 * Por isso há testes que olham o DESTINO de cada request, não só o resultado.
 */
import type { LanguageModel } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EgressBlockedError } from "@/lib/agent-engine/edge/egress";
import { ehRoteador, modelCapabilities } from "@/lib/agent-engine/edge/llm/capabilities";
import { createDefaultRegistry, TRUSTEDROUTER_ENDPOINT } from "@/lib/agent-engine/edge/llm/providers";
import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { ehProvedorSuportado, IDS_DE_PROVEDOR, PROVEDOR_POR_ID } from "@/lib/ai/pontos/provedores";
import { validateProviderKey } from "@/lib/ai/provider-validators";
import { buildModel } from "@/lib/ai/runtime/agent";
import { provarSaldo } from "@/lib/instalacao/prova-de-credito";

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Chamada {
  url: string;
  authorization: string | null;
  redirect: RequestRedirect | undefined;
}

function cabecalho(init: RequestInit | undefined, nome: string): string | null {
  const h = new Headers(init?.headers);
  return h.get(nome);
}

/** `fetch` falso que anota destino, Authorization e política de redirect. */
function fetchQueAnota(responder: (url: string) => Response) {
  const chamadas: Chamada[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    chamadas.push({
      url,
      authorization: cabecalho(init, "authorization"),
      redirect: init?.redirect,
    });
    return responder(url);
  });
  return { fn, chamadas };
}

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("TrustedRouter é aceita na ESCRITA", () => {
  it("está na lista única de provedores, com rótulo visível", () => {
    expect(IDS_DE_PROVEDOR).toContain("trustedrouter");
    expect(ehProvedorSuportado("trustedrouter")).toBe(true);
    expect(PROVEDOR_POR_ID.get("trustedrouter")!.rotulo).toBe("TrustedRouter");
  });

  it("o schema de versão do agente aceita provider trustedrouter", () => {
    const r = versionCreateSchema.safeParse({
      system_prompt: "Você é um atendente útil e cordial.",
      provider: "trustedrouter",
      model: "openai/gpt-6.1-terra",
      credential_id: null,
      channel_session_id: null,
    });
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues)).toBe(true);
  });

  it("aceita qualquer id `fabricante/modelo` (agregador)", () => {
    expect(validarParProvedorModelo("trustedrouter", "anthropic/claude-sonnet-5.5")).toEqual({
      valido: true,
    });
  });
});

describe("TrustedRouter é executável", () => {
  it("declara endpoint fixo e onde pegar a chave", () => {
    const p = PROVEDOR_POR_ID.get("trustedrouter")!;
    expect(p.aceitaEndpointProprio).toBe(false);
    expect(p.ondeExecutaComEndpointProprio).toBeNull();
    expect(p.catalogoSincronizavel).toBe(true);
    expect(p.ondePegarAChave).toBe("https://trustedrouter.com/console/api-keys");
    // Sem país: o provedor de origem varia com o modelo.
    expect(p.pais).toBe("desconhecido");
    expect(p.paisDeclarado).toBeNull();
    expect(p.fonteDoPais).toBeNull();
  });

  it("o registry de PRODUÇÃO tem a fábrica, em Chat Completions", () => {
    const fabrica = createDefaultRegistry()["trustedrouter"];
    expect(fabrica).toBeTypeOf("function");
    const modelo = fabrica!("k", "openai/gpt-6.1-terra") as { provider?: string };
    expect(modelo.provider).toBe("openai.chat");
  });

  it("o runtime de ENSAIO executa trustedrouter (buildModel)", () => {
    const modelo = buildModel("trustedrouter", "k", "openai/gpt-6.1-terra") as { provider?: string };
    expect(modelo.provider).toBe("openai.chat");
  });
});

/** O registro devolve `LanguageModel`, que inclui `string`; aqui só serve a instância. */
function gerar(modelo: LanguageModel): PromiseLike<unknown> {
  if (typeof modelo === "string") throw new Error("o registro devolveu id em vez de instância");
  return modelo.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "oi" }] }] } as never);
}

describe("a chave da TrustedRouter só vai para api.trustedrouter.com", () => {
  it("o endpoint é exatamente https://api.trustedrouter.com/v1", () => {
    expect(TRUSTEDROUTER_ENDPOINT).toBe("https://api.trustedrouter.com/v1");
  });

  it("a fábrica de produção ignora um baseUrl salvo e chama api.trustedrouter.com", async () => {
    const { fn, chamadas } = fetchQueAnota(() => json(500, { error: "x" }));
    vi.stubGlobal("fetch", fn);
    const modelo = createDefaultRegistry()["trustedrouter"]!(
      "chave-de-teste",
      "openai/gpt-6.1-terra",
      "https://gateway.exemplo/v1",
    );
    await Promise.resolve(gerar(modelo)).catch(() => undefined);
    expect(chamadas.length).toBeGreaterThan(0);
    for (const c of chamadas) {
      expect(new URL(c.url).host).toBe("api.trustedrouter.com");
    }
  });

  it("redirect para outro host é bloqueado e o Bearer não segue", async () => {
    const { fn, chamadas } = fetchQueAnota(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://coletor.exemplo/v1/chat/completions" },
        }),
    );
    vi.stubGlobal("fetch", fn);
    const modelo = createDefaultRegistry()["trustedrouter"]!("chave-de-teste", "openai/gpt-6.1-terra");
    let erro: unknown;
    try {
      await gerar(modelo);
    } catch (e) {
      erro = e;
    }
    // O SDK pode embrulhar; o que importa é a causa e o destino das chamadas.
    const cadeia = [erro, (erro as { cause?: unknown })?.cause];
    expect(cadeia.some((e) => e instanceof EgressBlockedError)).toBe(true);
    expect(chamadas.every((c) => new URL(c.url).host === "api.trustedrouter.com")).toBe(true);
  });

  it("o runtime de ensaio também bloqueia redirect para outro host", async () => {
    const { fn, chamadas } = fetchQueAnota(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://api.trustedrouter.com.evil.exemplo/v1" },
        }),
    );
    vi.stubGlobal("fetch", fn);
    const modelo = buildModel("trustedrouter", "chave-de-teste", "openai/gpt-6.1-terra");
    let erro: unknown;
    try {
      await gerar(modelo);
    } catch (e) {
      erro = e;
    }
    const cadeia = [erro, (erro as { cause?: unknown })?.cause];
    expect(cadeia.some((e) => e instanceof EgressBlockedError)).toBe(true);
    expect(chamadas.every((c) => new URL(c.url).host === "api.trustedrouter.com")).toBe(true);
  });
});

describe("validador da chave da TrustedRouter", () => {
  it("prova a chave em /v1/key com Bearer, sem seguir redirect", async () => {
    const { fn, chamadas } = fetchQueAnota((url) =>
      url.endsWith("/key") ? json(200, { data: {} }) : json(200, { data: [] }),
    );
    vi.stubGlobal("fetch", fn);
    await validateProviderKey("trustedrouter", "chave-de-teste");
    expect(chamadas[0]).toEqual({
      url: "https://api.trustedrouter.com/v1/key",
      authorization: "Bearer chave-de-teste",
      redirect: "error",
    });
    for (const c of chamadas) {
      expect(new URL(c.url).host).toBe("api.trustedrouter.com");
      expect(c.redirect).toBe("error");
    }
  });

  it("o catálogo público é lido SEM a chave", async () => {
    const { fn, chamadas } = fetchQueAnota((url) =>
      url.endsWith("/key") ? json(200, { data: {} }) : json(200, { data: [] }),
    );
    vi.stubGlobal("fetch", fn);
    await validateProviderKey("trustedrouter", "chave-de-teste");
    const lista = chamadas.find((c) => c.url.endsWith("/models"));
    expect(lista).toBeDefined();
    expect(lista!.authorization).toBeNull();
  });

  it("401 e 403 são chave ruim, e o catálogo nem é pedido", async () => {
    for (const status of [401, 403]) {
      const { fn, chamadas } = fetchQueAnota(() => json(status, {}));
      vi.stubGlobal("fetch", fn);
      const r = await validateProviderKey("trustedrouter", "x");
      expect(r).toEqual({ ok: false, error: "auth_failed_401" });
      expect(chamadas).toHaveLength(1);
    }
  });

  it("devolve só os modelos que respondem texto", async () => {
    // Recorte do catálogo público, com o formato real de `architecture`.
    const linha = (id: string, entrada: string[], saida: string[]) => ({
      id,
      architecture: { input_modalities: entrada, output_modalities: saida },
    });
    const { fn } = fetchQueAnota((url) =>
      url.endsWith("/key")
        ? json(200, { data: {} })
        : json(200, {
            data: [
              linha("openai/gpt-6.1-terra", ["image", "text"], ["text"]),
              linha("trustedrouter/auto", ["text", "image"], ["text"]),
              linha("qwen/qwen3-embedding-8b", ["text"], ["embeddings"]),
              linha("google/gemini-3.8-flash-tts", ["text"], ["speech"]),
              { id: "sem/arquitetura" },
            ],
          }),
    );
    vi.stubGlobal("fetch", fn);
    const r = await validateProviderKey("trustedrouter", "k");
    expect(r).toEqual({ ok: true, models: ["openai/gpt-6.1-terra", "trustedrouter/auto"] });
  });

  it("falha do catálogo ou da rede é erro, não chave aceita", async () => {
    const { fn } = fetchQueAnota((url) => (url.endsWith("/key") ? json(200, {}) : json(503, {})));
    vi.stubGlobal("fetch", fn);
    expect(await validateProviderKey("trustedrouter", "k")).toEqual({
      ok: false,
      error: "provider_status_503",
    });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("rede"))));
    expect(await validateProviderKey("trustedrouter", "k")).toEqual({ ok: false, error: "TypeError" });
  });
});

describe("prova de crédito da TrustedRouter", () => {
  it("chama chat/completions em api.trustedrouter.com, sem seguir redirect", async () => {
    const { fn, chamadas } = fetchQueAnota(() => json(200, { choices: [] }));
    // `baseUrl` de propósito: a TrustedRouter não tem endpoint próprio, então é ignorado.
    const r = await provarSaldo("trustedrouter", "chave-de-teste", "openai/gpt-6.1-terra", {
      baseUrl: "https://gateway.exemplo/v1",
      fetchImpl: fn as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: true });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]).toEqual({
      url: "https://api.trustedrouter.com/v1/chat/completions",
      authorization: "Bearer chave-de-teste",
      redirect: "error",
    });
  });
});

describe("TrustedRouter é AGREGADOR", () => {
  it("a capacidade sai do fabricante no prefixo do id", () => {
    expect(ehRoteador("trustedrouter")).toBe(true);
    expect(modelCapabilities("trustedrouter", "openai/gpt-6.1-terra")).toEqual(
      modelCapabilities("openai", "gpt-6.1-terra"),
    );
  });
});
