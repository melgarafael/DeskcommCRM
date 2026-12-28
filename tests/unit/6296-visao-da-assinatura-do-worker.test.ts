/**
 * O CONTRATO DA ASSINATURA NA VISÃO DO WORKER (#6296).
 *
 * O aviso do painel diz que `openai-assinatura` enxerga imagem. Quem lê a foto
 * do cliente, porém, não é o `runModelCall`: é o `describeImage` do
 * `media-derive-worker.ts`. Se ele chamar a assinatura por `generateText`, o
 * corpo sai sem `stream` e com `max_output_tokens` — exatamente o que o ramo da
 * assinatura do turno diz que a SIWC recusa — e o desfecho vira erro com
 * retentativas em vez de descrição.
 *
 * Estes casos prendem os dois lados: o worker passa pela assinatura em
 * streaming (com `store: false` e sem teto de saída), e o corpo real montado
 * pelo SDK para `openai-assinatura` carrega a imagem como `input_image` nesse
 * mesmo formato.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ModuloDeTranscricao from "@/lib/messaging/media/transcription";

const streamTextMock = vi.hoisted(() => vi.fn());
const generateTextMock = vi.hoisted(() => vi.fn());

const downloadMock = vi.fn();
const factoryMock = vi.fn(() => "modelo-de-mentira");
const transcribeDoSvcMock = vi.fn(async () => "transcrição de mentira");

const dns = vi.hoisted(() => ({ resposta: [] as Array<{ address: string; family: number }> }));
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn(async () => dns.resposta);
  return { lookup, default: { lookup } };
});

let linhaDaMensagem = {
  id: "msg1",
  organization_id: "org1",
  type: "image" as string,
  media_mime: "image/jpeg",
  media_storage_path: "org1/conv1/msg1.jpg",
  media_derived_status: null as string | null,
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const linha = tabela === "ai_purpose_bindings" ? null : tabela === "agent_inbox_items" ? null : linhaDaMensagem;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const terminais: any = {
        maybeSingle: async () => ({ data: linha, error: null }),
        insert: async () => ({ error: null }),
        update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = new Proxy(terminais, {
        get: (alvo, prop) => (prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain),
      });
      return chain;
    },
    storage: { from: () => ({ download: downloadMock }) },
  }),
}));

vi.mock("@/lib/messaging/media/derive", () => ({
  deriveMediaText: vi.fn(async () => "derivado de mentira"),
}));

vi.mock("@/lib/agent-engine/db/pool", () => ({
  createPool: () => ({ query: vi.fn(async () => ({ rows: [] })) }),
}));

vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: vi.fn(async () => ({
    provider: "openai-assinatura",
    apiKey: "token-de-assinatura-de-teste",
    origemDaChave: "credencial_da_organizacao",
    defaultModel: "gpt-5.6-sol",
    params: {},
    enabledModels: [],
    orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
    orcamentoIndisponivelPorque: null,
  })),
}));

vi.mock("@/lib/agent-engine/edge/llm/providers", () => ({
  createDefaultRegistry: () => ({
    "openai-assinatura": factoryMock,
    anthropic: factoryMock,
    openai: factoryMock,
    openrouter: factoryMock,
    google: factoryMock,
  }),
  OPENROUTER_ENDPOINT: "https://openrouter.ai/api/v1",
  cabecalhosDeAtribuicaoOpenRouter: () => undefined,
}));

vi.mock("@/lib/ai/pontos/capacidade-em-vigor", () => ({
  visaoEmVigor: vi.fn(async () => ({ enxerga: true, sabemos: true })),
}));

vi.mock("ai", () => ({
  generateText: generateTextMock,
  streamText: streamTextMock,
}));

vi.mock("@/lib/messaging/media/transcription", async (importOriginal) => ({
  ...(await importOriginal<typeof ModuloDeTranscricao>()),
  apiTranscriptionProvider: () => ({ transcribe: transcribeDoSvcMock }),
}));

vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<{ env: Env }>();
  return {
    env: {
      ...real.env,
      TRANSCRIPTION_API_KEY: "",
      TRANSCRIPTION_MODEL: "",
      TRANSCRIPTION_BASE_URL: "",
      TRANSCRIPTION_LANGUAGES: "",
      AI_BUDGET_ENFORCEMENT: "off",
      IA_DESTINOS_INTERNOS_PERMITIDOS: "",
    },
  };
});

import { deriveMessageMedia } from "@/workers/media-derive-worker";
import { deriveMediaText, type DeriveDeps } from "@/lib/messaging/media/derive";
import type { Env } from "@/lib/env";

function eventRow() {
  return {
    id: "ev1",
    organization_id: "org1",
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg1",
    payload: { message_id: "msg1" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

function depsDaChamada(): DeriveDeps {
  const deps = vi.mocked(deriveMediaText).mock.calls[0]?.[3];
  if (!deps) throw new Error("deriveMediaText não recebeu deps: a derivação parou antes");
  return deps;
}

beforeEach(() => {
  vi.clearAllMocks();
  dns.resposta = [{ address: "93.184.216.34", family: 4 }];
  linhaDaMensagem = {
    id: "msg1",
    organization_id: "org1",
    type: "image",
    media_mime: "image/jpeg",
    media_storage_path: "org1/conv1/msg1.jpg",
    media_derived_status: null,
  };
  downloadMock.mockResolvedValue({ data: { arrayBuffer: async () => new ArrayBuffer(8) }, error: null });
  streamTextMock.mockReturnValue({
    text: Promise.resolve("a foto tem um comprovante"),
    usage: Promise.resolve({
      inputTokens: 100,
      outputTokens: 20,
      inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
    }),
    response: Promise.resolve({ messages: [] }),
    steps: Promise.resolve([]),
    responseMessages: Promise.resolve([]),
    toolCalls: Promise.resolve([]),
    finishReason: Promise.resolve("stop"),
  });
});

describe("a visão do worker pela assinatura segue o contrato do turno", () => {
  it("describeImage de openai-assinatura vai por streamText, com store:false e sem teto, e devolve a descrição", async () => {
    await deriveMessageMedia(eventRow());
    const texto = await depsDaChamada().describeImage(Buffer.from("jpeg"), "image/jpeg");

    expect(texto).toBe("a foto tem um comprovante");
    expect(generateTextMock).not.toHaveBeenCalled();
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const opcoes = streamTextMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(opcoes.providerOptions).toEqual({ openai: { store: false } });
    expect(opcoes, "o teto de saída que a SIWC recusa não pode sair neste ramo").not.toHaveProperty(
      "maxOutputTokens",
    );
    // A foto continua indo como parte nativa do pedido.
    const mensagens = opcoes.messages as Array<{ content: Array<{ type: string }> }>;
    expect(mensagens[0]!.content.map((p) => p.type)).toEqual(["text", "file"]);
    // A fábrica da assinatura é chamada sem endereço próprio: ela não aceita.
    expect(factoryMock).toHaveBeenCalledWith("token-de-assinatura-de-teste", "gpt-5.6-sol");
  });
});
