import { streamText } from "ai";

/**
 * A ASSINATURA DO CHATGPT (SIWC) fala UM contrato de chamada só — o turno
 * (`run-model-call.ts`) e a visão do worker (`media-derive-worker.ts`) passam
 * por aqui (#6296).
 *
 * O contrato, medido no ramo da assinatura do motor: Responses API em
 * STREAMING, `store: false` e SEM opções de amostragem/teto de saída. O
 * `generateText` monta o pedido sem `stream` e com `max_output_tokens`, que
 * esse backend recusa; quem chamava a assinatura por ele (a foto do
 * `describeImage`) recebia erro em vez de descrição, com retentativas.
 *
 * Quem chama passa as opções comuns (model, messages, system, tools, ...). Aqui
 * mora SÓ o que o contrato da assinatura impõe. Não copie este bloco: um
 * segundo `streamText({ providerOptions: { openai: { store: false } } })` em
 * outro arquivo são duas cópias que um dia divergem — e a divergência só
 * apareceria no provedor, como erro com retentativa.
 *
 * O AI SDK devolve um `NoOutputGeneratedError` genérico quando o stream só
 * contém um erro; guardamos o evento original para preservar status e mensagem
 * do provedor — a classificação e a reserva precisam reconhecer 401/429, e a
 * tela de Execuções precisa explicar a falha real.
 */
type OpcoesDaAssinatura = Parameters<typeof streamText>[0];

export function iniciarAssinaturaEmStream(opcoes: OpcoesDaAssinatura) {
  let erroOriginalDoStream: unknown = null;
  const streamed = streamText({
    ...opcoes,
    providerOptions: { openai: { store: false } },
    onError: ({ error }) => {
      erroOriginalDoStream = error;
    },
  } as OpcoesDaAssinatura);
  return { streamed, erroOriginalDoStream: () => erroOriginalDoStream };
}

export async function chamarAssinaturaEmStream(opcoes: OpcoesDaAssinatura) {
  const { streamed, erroOriginalDoStream } = iniciarAssinaturaEmStream(opcoes);
  try {
    const [text, usage, response, steps, responseMessages, toolCalls, finishReason] = await Promise.all([
      streamed.text,
      streamed.usage,
      streamed.response,
      streamed.steps,
      streamed.responseMessages,
      // Lido por quem pede UMA ferramenta (propostas, valor da conversa).
      streamed.toolCalls,
      streamed.finishReason,
    ]);
    // `responseMessages` NO NÍVEL DE CIMA, e não só dentro de `response`
    // (#2657): o motor lê o campo em inbound-turn.ts
    // (`turn.result.responseMessages`) e é ele que a chamada de fechamento
    // re-serializa.
    return {
      text,
      usage,
      response: { ...response, messages: responseMessages },
      responseMessages,
      steps,
      toolCalls,
      finishReason,
    };
  } catch (erroDoSdk) {
    throw erroOriginalDoStream() ?? erroDoSdk;
  }
}
