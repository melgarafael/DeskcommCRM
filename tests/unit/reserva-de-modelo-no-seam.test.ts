/**
 * A reserva de modelo passando pelo `runModelCall` de verdade (#4600).
 *
 * Os testes da política (`reserva-de-modelo-configuravel.test.ts`) provam a
 * decisão. Este prova o seam: o principal falha por cota, a reserva assume com
 * o provedor, o modelo e o endereço DELA, e a reserva respeita a lista de
 * modelos que a empresa liberou.
 */
import { describe, expect, it, vi } from "vitest";
import { APICallError } from "ai";

vi.mock("@/lib/crypto/aes_gcm", () => ({
  byteaToBuffer: () => Buffer.from(""),
  decryptKey: () => "chave-da-empresa",
}));

import { runModelCall, normalizarErro } from "@/lib/agent-engine/edge/llm/run-model-call";
import {
  JANELA_DA_ESPERA_MS,
  deveEsperarSaldo,
  provedorSemSaldo,
} from "@/lib/agent-engine/queue/espera-de-saldo";

const ORG = "11111111-1111-4111-8111-111111111111";
const ENDERECO_DO_PONTO = "https://gateway.do-principal.exemplo/v1";
const RESERVA = { provider: "anthropic", model: "claude-reserva-1" };

function poolFalso(opts: { enabledModels: string[] }) {
  const consultas: Array<{ sql: string; params: unknown[] }> = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    consultas.push({ sql, params });
    if (sql.includes("settings->'llm'")) {
      return {
        rows: [
          {
            llm: {
              provider: "anthropic",
              default_model: "claude-padrao-da-org",
              params: {},
              enabled_models: opts.enabledModels,
            },
          },
        ],
      };
    }
    if (sql.includes("from ai_purpose_bindings")) {
      return {
        rows: [
          {
            purpose: "stage_classifier",
            provider: "openrouter",
            credential_id: null,
            model_id: "acme/principal-1",
            base_url: ENDERECO_DO_PONTO,
            is_enabled: true,
          },
        ],
      };
    }
    if (sql.includes("from ai_provider_credentials")) {
      return { rows: [{ api_key_encrypted: "x", api_key_iv: "y", api_key_tag: "z" }] };
    }
    if (sql.includes("insert into llm_calls")) return { rows: [{ id: "call-1" }] };
    return { rows: [] };
  });
  return { pool: { query } as never, consultas };
}

/** O 429 do principal: não retentável, para o seam receber o erro cru. */
function erroDeCota(): APICallError {
  return new APICallError({
    message: "Rate limit exceeded",
    url: "https://principal.exemplo/chat/completions",
    requestBodyValues: {},
    statusCode: 429,
    isRetryable: false,
  });
}

/**
 * O principal (openrouter) falha; a reserva (anthropic) responde.
 *
 * `erroDaReserva` permite provar o turno em que as DUAS pontas falham — o caso em
 * que a espera de 6 h da fila depende de a principal continuar visível na causa.
 */
function registry(opcoes: { erroDoPrincipal?: unknown; erroDaReserva?: unknown } = {}) {
  const chamadas: Array<{ provider: string; modelId: string; baseUrl: string | undefined }> = [];
  const erroDoPrincipal = "erroDoPrincipal" in opcoes ? opcoes.erroDoPrincipal : erroDeCota();
  const erroDaReserva = "erroDaReserva" in opcoes ? opcoes.erroDaReserva : null;
  const fabrica = (provider: string, erro: unknown | null | undefined) => (_chaveDaApi: string, modelId: string, baseUrl?: string) => {
    chamadas.push({ provider, modelId, baseUrl });
    return {
      specificationVersion: "v3",
      provider,
      modelId,
      doGenerate: async () => {
        if (erro !== null && erro !== undefined) {
          // Não retentável: o SDK não repete e o seam recebe o erro cru.
          // O caso embrulhado (RetryError) está em reserva-de-modelo-erro-embrulhado.
          throw erro;
        }
        return {
          content: [{ type: "text", text: "resposta da reserva" }],
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 1, text: 1, reasoning: 0 },
          },
          warnings: [],
        };
      },
    } as never;
  };
  return {
    chamadas,
    registry: {
      openrouter: fabrica("openrouter", erroDoPrincipal),
      anthropic: fabrica("anthropic", erroDaReserva),
    },
  };
}

const cfg = {
  anthropicApiKey: "chave-anthropic-da-instalacao",
  openrouterApiKey: "chave-openrouter-da-instalacao",
  cacheTtl: "1h" as const,
};

function chamar(
  enabledModels: string[],
  opcoes: { erroDoPrincipal?: unknown; erroDaReserva?: unknown } = {},
) {
  const { pool, consultas } = poolFalso({ enabledModels });
  const { registry: reg, chamadas } = registry(opcoes);
  const execucao = runModelCall(
    pool,
    cfg,
    {
      tenantId: ORG,
      purpose: "stage_classifier",
      messages: [{ role: "user", content: "oi" }],
      llmOverride: { reservaDeModelo: RESERVA },
    },
    { registry: reg, agora: new Date("2026-11-15T12:00:00.000Z") },
  );
  return { execucao, consultas, chamadas };
}

describe("a reserva de modelo no seam", () => {
  it("o principal estoura a cota e a reserva responde com o modelo dela", async () => {
    const { execucao, chamadas } = chamar([]);
    const r = await execucao;
    expect(r.result.text).toBe("resposta da reserva");
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter", "anthropic"]);
    expect(chamadas[1]!.modelId).toBe("claude-reserva-1");
    // A linha de llm_calls e a tela de Execuções dizem de onde veio a resposta.
    expect(r.provider).toBe("anthropic");
    expect(r.model).toBe("claude-reserva-1");
    expect(r.origem).toBe("reserva_do_modelo");
  });

  it("a reserva NÃO herda o endereço do ponto do principal", async () => {
    const { execucao, chamadas } = chamar([]);
    await execucao;
    expect(chamadas[0]!.baseUrl).toBe(ENDERECO_DO_PONTO);
    expect(chamadas[1]!.baseUrl).not.toBe(ENDERECO_DO_PONTO);
  });

  it("reserva fora da lista de modelos liberados não é chamada, e o erro original sobe", async () => {
    const { execucao, chamadas } = chamar(["acme/principal-1"]);
    await expect(execucao).rejects.toThrow(/Rate limit exceeded/);
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter"]);
  });
});

/**
 * #5873 — O 400 DA CONTA VAZIA NO SEAM.
 *
 * A política está provada acima; aqui a prova é de ponta: o 400 com o motivo de
 * saldo troca de credencial, o 400 de corpo inválido NÃO gasta segunda chamada, e
 * o turno em que as duas pontas falham continua esperando a recarga (o erro da
 * principal sobrevive na `cause`).
 */
describe("#5873 — 400 da Anthropic no seam", () => {
  const CORPO_DA_ANTHROPIC =
    "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.";

  /** O 400 como o @ai-sdk/anthropic monta: a mensagem é `data.error.message`. */
  function erroDaAnthropic(statusCode: number, message: string): APICallError {
    return new APICallError({
      message,
      url: "https://api.anthropic.com/v1/messages",
      requestBodyValues: {},
      statusCode,
      responseBody: JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message },
      }),
      isRetryable: false,
    });
  }

  it("400 de SALDO: a reserva assume e responde (uma tentativa em cada ponta)", async () => {
    const { execucao, chamadas } = chamar([], {
      erroDoPrincipal: erroDaAnthropic(400, CORPO_DA_ANTHROPIC),
    });
    const r = await execucao;
    expect(r.result.text).toBe("resposta da reserva");
    expect(r.provider).toBe("anthropic");
    expect(r.origem).toBe("reserva_do_modelo");
    // O corpo recusado viaja UMA vez para cada credencial — nunca duas na mesma.
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter", "anthropic"]);
  });

  it("400 de CORPO INVÁLIDO: sem retry e sem reserva, o erro é o do pedido", async () => {
    const { execucao, chamadas } = chamar([], {
      erroDoPrincipal: erroDaAnthropic(400, "messages.0.content: Input should be a valid array"),
    });
    await expect(execucao).rejects.toThrow(/Input should be a valid array/);
    // Nenhuma segunda chamada: o mesmo payload seria recusado de novo.
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter"]);
  });

  it("sem saldo na principal E falha na reserva: o erro da reserva sobe com a causa, e a espera de 6 h continua", async () => {
    const falhaDaReserva = erroDaAnthropic(503, "Service Unavailable");
    const { execucao, chamadas } = chamar([], {
      erroDoPrincipal: erroDaAnthropic(400, CORPO_DA_ANTHROPIC),
      erroDaReserva: falhaDaReserva,
    });
    const erroQueSubiu = await execucao.then(
      () => {
        throw new Error("o turno devia ter falhado: a reserva respondeu 503");
      },
      (e: unknown) => e,
    );
    // Quem caiu por último continua sendo a reserva (é o que a aba Execuções conta)...
    expect(normalizarErro(erroQueSubiu).http_status).toBe(503);
    // ...e a falta de saldo da principal não desaparece: a fila a reconhece na causa.
    expect(provedorSemSaldo(erroQueSubiu)).toBe("anthropic");
    expect(deveEsperarSaldo({ created_at: new Date(Date.now() - 60_000) }, erroQueSubiu)).toBe(true);
    // O teto da espera não mudou nesta issue: 6 h.
    expect(JANELA_DA_ESPERA_MS).toBe(6 * 60 * 60_000);
    // Uma tentativa em cada ponta; a recusa não vira laço.
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter", "anthropic"]);
  });

  it("429 na principal e reserva sem status: o erro da reserva não herda o status da principal", async () => {
    const { execucao } = chamar([], { erroDaReserva: new Error("The operation was aborted due to timeout") });
    const erroQueSubiu = await execucao.then(
      () => {
        throw new Error("o turno devia ter falhado");
      },
      (e: unknown) => e,
    );
    expect(normalizarErro(erroQueSubiu)).toMatchObject({ error_code: "provedor_indisponivel", http_status: null });
  });

  it("429 continua caindo como cota (comportamento de hoje intacto)", async () => {
    const { execucao, chamadas } = chamar([]);
    const r = await execucao;
    expect(r.origem).toBe("reserva_do_modelo");
    expect(chamadas.map((c) => c.provider)).toEqual(["openrouter", "anthropic"]);
  });
});
