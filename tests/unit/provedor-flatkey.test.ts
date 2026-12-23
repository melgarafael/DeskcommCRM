/**
 * A Flatkey É PROVEDOR DE PRIMEIRA CLASSE, é AGREGADOR, e a chave só vai para
 * `router.flatkey.ai`.
 *
 * Mesmo formato de `provedor-aimlapi.test.ts`: `provedores-x-registry.test.ts`
 * casa a lista com o registry genérico, e ESTE arquivo prende o caso concreto.
 * Duas diferenças para a AI/ML API: a lista de modelos EXIGE a chave (então uma
 * chamada só prova e lista), e os ids não trazem o prefixo do fabricante, por
 * isso quem diz se o modelo enxerga imagem é o catálogo.
 */
import type { LanguageModel } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EgressBlockedError } from "@/lib/agent-engine/edge/egress";
import { capacidadeEhConhecida, ehRoteador } from "@/lib/agent-engine/edge/llm/capabilities";
import { createDefaultRegistry, FLATKEY_ENDPOINT } from "@/lib/agent-engine/edge/llm/providers";
import { normalizarErro } from "@/lib/agent-engine/edge/llm/run-model-call";
import { provedorSemSaldo } from "@/lib/agent-engine/queue/espera-de-saldo";
import { versionCreateSchema } from "@/lib/ai/agents/validation";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { enxergaImagem } from "@/lib/ai/pontos/capacidade-em-vigor";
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

const MODELO = "deepseek-v4-1-flash-1214";
const HOST = "router.flatkey.ai";

describe("a Flatkey é aceita na ESCRITA", () => {
  it("está na lista única de provedores, com rótulo visível", () => {
    expect(IDS_DE_PROVEDOR).toContain("flatkey");
    expect(ehProvedorSuportado("flatkey")).toBe(true);
    expect(PROVEDOR_POR_ID.get("flatkey")!.rotulo).toBe("Flatkey");
  });

  it("o schema de versão do agente aceita provider flatkey", () => {
    const r = versionCreateSchema.safeParse({
      system_prompt: "Você é um atendente útil e cordial.",
      provider: "flatkey",
      model: MODELO,
      credential_id: null,
      channel_session_id: null,
    });
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues)).toBe(true);
  });

  it("aceita id sem prefixo, inclusive de família de outro provedor (agregador)", () => {
    // `deepseek-*` na lista de famílias é da DeepSeek; num agregador não é erro.
    for (const id of [MODELO, "glm-5.4", "qwen4-max", "kimi-k3.1-pro"]) {
      expect(validarParProvedorModelo("flatkey", id)).toEqual({ valido: true });
    }
  });
});

describe("a Flatkey é executável", () => {
  it("declara endpoint fixo, sede e onde pegar a chave", () => {
    const p = PROVEDOR_POR_ID.get("flatkey")!;
    expect(p.aceitaEndpointProprio).toBe(false);
    expect(p.ondeExecutaComEndpointProprio).toBeNull();
    // A lista de modelos pede a chave: não há API pública para sincronizar.
    expect(p.catalogoSincronizavel).toBe(false);
    expect(p.ondePegarAChave).toBe("https://console.flatkey.ai/keys");
    expect(p.sede).toBe("US");
    // A sede não é declaração sobre onde o texto é processado (#4588).
    expect(p.paisDeclarado).toBeNull();
    expect(p.fonteDoPais).toBeNull();
  });

  it("o registry de PRODUÇÃO tem a fábrica, em Chat Completions", () => {
    const fabrica = createDefaultRegistry()["flatkey"];
    expect(fabrica).toBeTypeOf("function");
    const modelo = fabrica!("k", MODELO) as { provider?: string };
    expect(modelo.provider).toBe("openai.chat");
  });

  it("o runtime de ENSAIO executa flatkey (buildModel)", () => {
    const modelo = buildModel("flatkey", "k", MODELO) as { provider?: string };
    expect(modelo.provider).toBe("openai.chat");
  });
});

/** O registro devolve `LanguageModel`, que inclui `string`; aqui só serve a instância. */
function gerar(modelo: LanguageModel): PromiseLike<unknown> {
  if (typeof modelo === "string") throw new Error("o registro devolveu id em vez de instância");
  return modelo.doGenerate({
    prompt: [{ role: "user", content: [{ type: "text", text: "oi" }] }],
  } as never);
}

describe("a chave da Flatkey só vai para router.flatkey.ai", () => {
  it("o endpoint é exatamente https://router.flatkey.ai/v1", () => {
    expect(FLATKEY_ENDPOINT).toBe("https://router.flatkey.ai/v1");
  });

  it("a fábrica de produção ignora um baseUrl salvo e chama router.flatkey.ai", async () => {
    const { fn, chamadas } = fetchQueAnota(() => json(500, { error: "x" }));
    vi.stubGlobal("fetch", fn);
    const modelo = createDefaultRegistry()["flatkey"]!(
      "chave-de-teste",
      MODELO,
      "https://gateway.exemplo/v1",
    );
    await Promise.resolve(gerar(modelo)).catch(() => undefined);
    expect(chamadas.length).toBeGreaterThan(0);
    for (const c of chamadas) {
      expect(c.url).toBe("https://router.flatkey.ai/v1/chat/completions");
    }
  });

  it.each([
    ["produção", () => createDefaultRegistry()["flatkey"]!("chave-de-teste", MODELO)],
    ["ensaio", () => buildModel("flatkey", "chave-de-teste", MODELO)],
  ])("redirect para outro host é bloqueado em %s, e o Bearer não segue", async (_nome, monta) => {
    const { fn, chamadas } = fetchQueAnota(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://router.flatkey.ai.evil.exemplo/v1/chat/completions" },
        }),
    );
    vi.stubGlobal("fetch", fn);
    let erro: unknown;
    try {
      await gerar(monta());
    } catch (e) {
      erro = e;
    }
    // O SDK pode embrulhar; o que importa é a causa e o destino das chamadas.
    const cadeia = [erro, (erro as { cause?: unknown })?.cause];
    expect(cadeia.some((e) => e instanceof EgressBlockedError)).toBe(true);
    expect(chamadas.every((c) => new URL(c.url).host === HOST)).toBe(true);
  });
});

describe("validador da chave da Flatkey", () => {
  it("prova e lista numa chamada só, com Bearer e sem seguir redirect", async () => {
    const { fn, chamadas } = fetchQueAnota(() => json(200, { success: true, object: "list", data: [] }));
    vi.stubGlobal("fetch", fn);
    const r = await validateProviderKey("flatkey", "chave-de-teste");
    expect(r).toEqual({ ok: true, models: [] });
    expect(chamadas).toEqual([
      {
        url: "https://router.flatkey.ai/v1/models",
        authorization: "Bearer chave-de-teste",
        redirect: "error",
      },
    ]);
  });

  it("401 e 403 são chave ruim", async () => {
    for (const status of [401, 403]) {
      const { fn } = fetchQueAnota(() => json(status, {}));
      vi.stubGlobal("fetch", fn);
      expect(await validateProviderKey("flatkey", "x")).toEqual({
        ok: false,
        error: "auth_failed_401",
      });
    }
  });

  it("devolve só os modelos de texto, e uma linha sem `type` não some", async () => {
    const { fn } = fetchQueAnota(() =>
      json(200, {
        data: [
          { id: MODELO, type: "text" },
          { id: "seedream-5-0", type: "image" },
          { id: "seedance-2.0-mini", type: "video" },
          { id: "modelo-sem-tipo" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fn);
    expect(await validateProviderKey("flatkey", "k")).toEqual({
      ok: true,
      models: [MODELO, "modelo-sem-tipo"],
    });
  });
});

describe("prova de crédito da Flatkey", () => {
  it("chama chat/completions em router.flatkey.ai, sem seguir redirect", async () => {
    const { fn, chamadas } = fetchQueAnota(() => json(200, { choices: [] }));
    // `baseUrl` de propósito: a Flatkey não tem endpoint próprio, então é ignorado.
    const r = await provarSaldo("flatkey", "chave-de-teste", MODELO, {
      baseUrl: "https://gateway.exemplo/v1",
      fetchImpl: fn as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: true });
    expect(chamadas).toEqual([
      {
        url: "https://router.flatkey.ai/v1/chat/completions",
        authorization: "Bearer chave-de-teste",
        redirect: "error",
      },
    ]);
  });
});

describe("conta da Flatkey sem saldo", () => {
  /** 403 com o texto no idioma da conta; o que identifica o motivo é o código. */
  const semSaldo = (status = 403) =>
    json(status, {
      error: {
        message: "Cota de usuário insuficiente, cota restante: $0.000000",
        param: "",
        code: "insufficient_user_quota",
      },
    });

  it.each([403, 402])("a prova de crédito (%s) diz saldo, e não chave recusada", async (status) => {
    const { fn } = fetchQueAnota(() => semSaldo(status));
    const r = await provarSaldo("flatkey", "chave-de-teste", MODELO, {
      fetchImpl: fn as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ ok: false, codigo: "limite_ou_saldo", httpStatus: status });
  });

  it("no atendimento, a resposta espera a recarga e a tela dá o motivo certo", async () => {
    const { fn } = fetchQueAnota(() => semSaldo());
    vi.stubGlobal("fetch", fn);
    const erro = await Promise.resolve(
      gerar(createDefaultRegistry()["flatkey"]!("chave-de-teste", MODELO)),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(provedorSemSaldo(erro)).toBe("flatkey");
    const n = normalizarErro(erro);
    expect(n.error_code).toBe("limite_ou_saldo");
    // A faixa de saldo do topo do app lê só o que fica gravado: o código vai junto.
    expect(n.error_message).toContain("insufficient_user_quota");
  });

  it("um 403 sem esse código continua sendo chave recusada", async () => {
    const { fn } = fetchQueAnota(() =>
      json(403, { error: { message: "This key does not have access to this model." } }),
    );
    const r = await provarSaldo("flatkey", "chave-de-teste", MODELO, {
      fetchImpl: fn as unknown as typeof fetch,
    });
    expect(r).toMatchObject({ ok: false, codigo: "credencial_recusada" });
  });
});

describe("a Flatkey é AGREGADOR com id sem prefixo", () => {
  it("o registro não chuta a capacidade; quem decide é o catálogo", () => {
    expect(ehRoteador("flatkey")).toBe(true);
    expect(capacidadeEhConhecida("flatkey", MODELO)).toBe(false);
    expect(enxergaImagem({ provider: "flatkey", modelId: MODELO, doCatalogo: true })).toBe(true);
    expect(enxergaImagem({ provider: "flatkey", modelId: MODELO, doCatalogo: false })).toBe(false);
  });
});
