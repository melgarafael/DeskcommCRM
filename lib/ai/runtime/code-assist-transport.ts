/**
 * O `fetch` QUE LEVA O SDK DO GOOGLE PARA O CODE ASSIST.
 *
 * O SDK (`@ai-sdk/google`) fala o dialeto público: `POST {base}/v1beta/models/
 * {modelo}:streamGenerateContent?...` com `x-goog-api-key`. O Code Assist fala
 * outro, no mesmo host para outro caminho, e embrulha pedido e resposta. Em vez
 * de reescrever o adaptador inteiro (schema, ferramentas, contagem de tokens,
 * imagem), a tradução acontece **na borda**: um `fetch` que recebe o pedido do
 * SDK, embrulha, manda para `v1internal:<método>` e desembrulha a volta.
 *
 * Por que a borda e não um adaptador novo: o envelope carrega o corpo do SDK
 * **inteiro** dentro de `request`. Tudo o que o SDK sabe montar — ferramentas,
 * `systemInstruction`, `generationConfig`, partes multimodais — continua sendo
 * montado por ele. O que muda é o embrulho, e embrulho é tradução, não
 * comportamento.
 *
 * ## O que é recusado, e por quê
 *
 * `:countTokens` e `:embedContent` não existem neste dialeto. Recusar com nome
 * (`code_assist_pedido_desconhecido`) é melhor do que repassar para o host do
 * Code Assist e receber um 404 que parece culpa do modelo.
 */

import {
  desembrulharEventoSse,
  desembrulharResposta,
  ENDPOINT_CODE_ASSIST,
  envelopeDeGeracao,
  lerProjetoDeLoadCodeAssist,
  modeloDaUrl,
} from "@/lib/ai/pontos/gemini-code-assist";

/** Métodos do dialeto do SDK que têm equivalente no Code Assist. */
const METODOS_ACEITOS = new Set(["generateContent", "streamGenerateContent"]);

export class PedidoForaDoCodeAssistError extends Error {
  constructor(public readonly metodo: string) {
    super(
      `code_assist_pedido_desconhecido: "${metodo}" não existe no Cloud Code Assist — ` +
        "use a chave da API (AI Studio) para contagem de tokens e embeddings.",
    );
    this.name = "PedidoForaDoCodeAssistError";
  }
}

export interface OpcoesDoFetchDoCodeAssist {
  /** `access_token` OAuth da empresa (o `apiKey` que o SDK recebe). */
  token: string;
  /**
   * O projeto do Code Assist. OPCIONAL de propósito (#6056): a fábrica de
   * modelo recebe só `(apiKey, modelId)`, e o projeto não cabe ali sem virar
   * string opaca atravessando log e erro. Ausente, ele é descoberto na primeira
   * chamada por `loadCodeAssist` e memorizado — uma ida de rede por instância,
   * não por requisição.
   */
  projeto?: string | null;
  /** Injeção para teste; em produção, o `fetch` global. */
  buscar?: typeof fetch;
  /** Id do pedido; injetado para o teste ser determinístico. */
  gerarId?: () => string;
}

function idAleatorio(): string {
  const cripto = globalThis.crypto;
  if (cripto?.randomUUID) return cripto.randomUUID();
  return `p-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Reescreve o stream SSE de `\n`-delimitado, desembrulhando cada `data:`.
 *
 * O buffer é obrigatório: o chunk da rede não respeita linha. Um `data:` pode
 * chegar partido em dois chunks, e desembrulhar sem buffer produziria JSON
 * inválido no meio do stream — o consumidor veria "resposta vazia" e não o
 * erro.
 */
export function fluxoDesembrulhado(origem: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decodificador = new TextDecoder();
  const codificador = new TextEncoder();
  let resto = "";
  return origem.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controlador) {
        resto += decodificador.decode(chunk, { stream: true });
        const linhas = resto.split("\n");
        resto = linhas.pop() ?? "";
        for (const linha of linhas) {
          controlador.enqueue(codificador.encode(`${desembrulharEventoSse(linha)}\n`));
        }
      },
      flush(controlador) {
        if (resto !== "") controlador.enqueue(codificador.encode(desembrulharEventoSse(resto)));
      },
    }),
  );
}

export function criarFetchDoCodeAssist(opcoes: OpcoesDoFetchDoCodeAssist): typeof fetch {
  const buscar = opcoes.buscar ?? fetch;
  const gerarId = opcoes.gerarId ?? idAleatorio;

  let projetoMemo: string | null = opcoes.projeto ?? null;
  let projetoEmCurso: Promise<string> | null = null;

  const descobrirProjeto = async (): Promise<string> => {
    const resposta = await buscar(`${ENDPOINT_CODE_ASSIST}/v1internal:loadCodeAssist`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opcoes.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ metadata: { pluginType: "GEMINI_CLI" } }),
    });
    if (!resposta.ok) {
      throw new Error(
        `code_assist_load_code_assist_recusado: ${resposta.status} — a conta não tem Code Assist provisionado ou o token não tem o escopo cloud-platform`,
      );
    }
    const json = await resposta.json().catch(() => null);
    const projeto = lerProjetoDeLoadCodeAssist(desembrulharResposta(json));
    if (!projeto) {
      throw new Error(
        "code_assist_sem_projeto: o loadCodeAssist não devolveu projeto — ajuste o projeto no Google Cloud antes de usar a conta",
      );
    }
    return projeto;
  };

  const projeto = async (): Promise<string> => {
    if (projetoMemo !== null) return projetoMemo;
    if (projetoEmCurso === null) projetoEmCurso = descobrirProjeto();
    projetoMemo = await projetoEmCurso;
    return projetoMemo;
  };

  const doCodeAssist = async (entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    const alvo = modeloDaUrl(url);
    if (!alvo || !METODOS_ACEITOS.has(alvo.metodo)) {
      throw new PedidoForaDoCodeAssistError(alvo?.metodo ?? "desconhecido");
    }

    const corpoBruto = init?.body;
    if (typeof corpoBruto !== "string") {
      throw new Error("code_assist_corpo_nao_json: o SDK precisa mandar o corpo serializado");
    }

    const cabecalhos = new Headers(init?.headers);
    // A chave vai no header do dialeto público; aqui quem autentica é o Bearer.
    cabecalhos.delete("x-goog-api-key");
    cabecalhos.delete("authorization");
    cabecalhos.set("authorization", `Bearer ${opcoes.token}`);
    cabecalhos.set("content-type", "application/json");

    const envelope = envelopeDeGeracao({
      modelo: alvo.modelo,
      projeto: await projeto(),
      corpo: JSON.parse(corpoBruto),
      idDoPedido: gerarId(),
    });

    const destino = `${ENDPOINT_CODE_ASSIST}/v1internal:${alvo.metodo}${
      alvo.metodo === "streamGenerateContent" ? "?alt=sse" : ""
    }`;

    const resposta = await buscar(destino, {
      method: "POST",
      headers: cabecalhos,
      body: JSON.stringify(envelope),
      ...(init?.signal ? { signal: init.signal } : {}),
    });

    if (!resposta.ok || alvo.metodo === "generateContent") {
      // Erro do backend tem corpo JSON com o motivo real; mensagem vazia faria
      // o operador ler "erro do provedor" sem o `SERVICE_DISABLED`/`403` que
      // explica o que provisionar.
      if (!resposta.ok) return resposta;
      const json = await resposta.json().catch(() => null);
      if (json === null) {
        throw new Error("code_assist_resposta_nao_json: o Code Assist devolveu corpo não-JSON");
      }
      return new Response(JSON.stringify(desembrulharResposta(json)), {
        status: resposta.status,
        headers: { "content-type": "application/json" },
      });
    }

    if (!resposta.body) return resposta;
    return new Response(fluxoDesembrulhado(resposta.body), {
      status: resposta.status,
      headers: resposta.headers,
    });
  };

  return doCodeAssist as typeof fetch;
}
