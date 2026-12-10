/**
 * O FECHAMENTO DO TURNO pede UMA correção antes de a fila re-tentar o turno inteiro.
 *
 * Medido em produção (27/09/2026): com um modelo barato no ponto `checkpoint`, a
 * declaração voltava às vezes com uma chave a mais (`declaracao: unrecognized_keys`),
 * o job falhava e a fila repetia o TURNO — a chamada principal do agente incluída:
 * até 30¢ numa mensagem para economizar ~1¢ no fechamento.
 *
 * O que este arquivo prende:
 * - fechamento válido: uma chamada só, sem correção;
 * - recusado e corrigido: a 2ª chamada leva a resposta recusada e o PROBLEMA (caminho
 *   e código do Zod, nunca o texto do modelo), e o conteúdo corrigido vale;
 * - recusado duas vezes: sobe o mesmo erro de antes, e a fila re-tenta como sempre;
 * - falha do fornecedor não é recusa: sobe na hora, sem 2ª chamada;
 * - a correção nomeia os campos que não existem e lista os certos, tirados do schema;
 * - o `.strict()` da declaração continua valendo — a correção não apaga campo;
 * - a reserva de formato: recusado duas vezes num modelo que não é o do agente, a 3ª
 *   chamada vai ao modelo do agente, com o mesmo ajuste — e só nesse caso;
 * - 1ª resposta vazia (ou só espaços): a correção vai SEM o turno `assistant` — a
 *   Anthropic recusa bloco de texto vazio com 400, e o 400 não é recusa (#5781).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";
import { describe, expect, it, vi } from "vitest";

import {
  CHECKPOINT_INSTRUCTION,
  checkpointContentSchema,
  correcaoDoFechamento,
  fecharOTurno,
  FechamentoRecusado,
  parseCheckpointText,
  tirarLinkDaReuniao,
} from "@/lib/agent-engine/agent/abertura/checkpoint";
import { declaracaoDoTurnoSchema } from "@/lib/agent-engine/agent/declaracao";

const VALIDO = JSON.stringify({
  commitments: [],
  objections: [],
  next_action: "confirmar a entrega",
  rolling_summary: "Cliente pediu o producto y pasó la ubicación.",
  declaracao: { intencoes: [], promessas: [], nada_a_declarar: true },
});

// O defeito medido: uma chave que o contrato não tem, dentro da declaração.
const COM_CHAVE_A_MAIS = JSON.stringify({
  commitments: [],
  objections: [],
  next_action: null,
  rolling_summary: "resumo",
  declaracao: { intencoes: [], promessas: [], nada_a_declarar: true, observacoes: "x" },
});

type Extra = Array<{ role: "assistant" | "user"; content: string }>;

function modelo(...respostas: string[]) {
  const chamadas: Extra[] = [];
  const pedir = vi.fn(async (extra: Extra) => {
    chamadas.push(extra);
    const text = respostas[chamadas.length - 1];
    if (text === undefined) throw new Error("chamada a mais do que o esperado");
    return { text, callId: `call-${chamadas.length}` };
  });
  return { pedir, chamadas };
}

describe("o fechamento do turno corrige antes de repetir o turno", () => {
  it("válido de primeira: uma chamada só, sem correção", async () => {
    const m = modelo(VALIDO);
    const r = await fecharOTurno({ pedir: m.pedir });
    expect(m.pedir).toHaveBeenCalledTimes(1);
    expect(m.chamadas[0]).toEqual([]);
    expect(r.corrigido).toBe(false);
    expect(r.resposta.callId).toBe("call-1");
    expect(r.content.next_action).toBe("confirmar a entrega");
  });

  it("⭐ chave a mais na declaração: a 2ª chamada leva a resposta recusada e o problema — e o conteúdo corrigido vale", async () => {
    const m = modelo(COM_CHAVE_A_MAIS, VALIDO);
    const log = { warn: vi.fn() };
    const r = await fecharOTurno({ pedir: m.pedir, log });

    expect(m.pedir).toHaveBeenCalledTimes(2);
    const [assistente, correcao] = m.chamadas[1]!;
    expect(assistente).toEqual({ role: "assistant", content: COM_CHAVE_A_MAIS });
    expect(correcao!.role).toBe("user");
    expect(correcao!.content).toContain("declaracao: unrecognized_keys (campos que não existem: observacoes)");
    // E diz os nomes CERTOS — medido com GPT-5.6 Luna: o erro é traduzir "intencoes"
    // para "intenciones"; a correção genérica corrigiu 1 de 5, esta 14 de 14.
    expect(correcao!.content).toContain(
      "dentro de declaracao: intencoes (cada item com o_que e evidencia), promessas (cada item com o_que e prazo) e nada_a_declarar",
    );
    expect(r.corrigido).toBe(true);
    expect(r.resposta.callId).toBe("call-2");
    expect(r.content.declaracao).toEqual({ intencoes: [], promessas: [], nada_a_declarar: true });

    // O log diz O QUE falhou — nunca o texto do modelo (pode carregar PII da conversa).
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.warn.mock.calls[0])).not.toContain("resumo");
    expect(JSON.stringify(log.warn.mock.calls[0])).not.toContain("observacoes");
  });

  it("recusado duas vezes: sobe o mesmo erro de antes, e a fila re-tenta o turno como sempre", async () => {
    const m = modelo(COM_CHAVE_A_MAIS, "sem json nenhum");
    await expect(fecharOTurno({ pedir: m.pedir })).rejects.toThrow(
      "fechamento do turno sem JSON de checkpoint — run re-tentado pela fila",
    );
    expect(m.pedir).toHaveBeenCalledTimes(2);
  });

  it("falha do fornecedor não é recusa: sobe na hora, sem 2ª chamada", async () => {
    const pedir = vi.fn(async () => {
      throw new Error("provider 503");
    });
    await expect(fecharOTurno({ pedir })).rejects.toThrow("provider 503");
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it("o ajuste (link da reunião) vale nas duas tentativas", async () => {
    const comLink = VALIDO.replace("confirmar a entrega", "entrar em https://meet.google.com/abc-defg-hij");
    const m = modelo(COM_CHAVE_A_MAIS, comLink);
    const r = await fecharOTurno({ pedir: m.pedir, ajustar: (t) => t.replace(/https:\/\/meet\.google\.com\/[a-z-]+/g, "[link]") });
    expect(r.content.next_action).toBe("entrar em [link]");
  });

  it("os nomes da correção saem do schema: campo novo no contrato aparece na correção sem editar o texto", () => {
    const texto = correcaoDoFechamento("x");
    for (const campo of Object.keys(checkpointContentSchema.shape)) expect(texto).toContain(campo);
    for (const campo of Object.keys(declaracaoDoTurnoSchema.shape)) expect(texto).toContain(campo);
  });

  it("o .strict() continua valendo: o parse segue recusando campo a mais (a correção ensina, não apaga)", () => {
    expect(() => parseCheckpointText(COM_CHAVE_A_MAIS)).toThrow(FechamentoRecusado);
    expect(correcaoDoFechamento("declaracao: unrecognized_keys")).toMatch(/com estes nomes e nenhum outro/);
  });

  it("o turno fecha por aqui — e com a instrução de sempre como primeira pergunta", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(fonte).toContain("await fecharOTurno({");
    expect(fonte).toMatch(/\{ role: 'user', content: CHECKPOINT_INSTRUCTION \},\s*\.\.\.correcao,/);
    expect(CHECKPOINT_INSTRUCTION).toContain("Sem texto fora do JSON.");
  });
  it("corrige o_what no segundo compromisso sem apagar a promessa", async () => {
    const promessa = { o_que: "retornar a resposta da equipe", prazo: null };
    const corrigido = { ...JSON.parse(VALIDO), declaracao: { intencoes: [], promessas: [{ o_que: "confirmar o pedido", prazo: null }, promessa], nada_a_declarar: false } };
    const invalido = JSON.parse(JSON.stringify(corrigido));
    invalido.declaracao.promessas[1] = { o_what: promessa.o_que, prazo: null };
    const m = modelo(JSON.stringify(invalido), JSON.stringify(corrigido));
    const r = await fecharOTurno({ pedir: m.pedir });
    expect(m.pedir).toHaveBeenCalledTimes(2);
    expect(m.chamadas[1]![1]!.content).toContain("declaracao.promessas.1.o_que: invalid_type");
    expect(r.corrigido).toBe(true);
    expect(r.content.declaracao?.promessas).toEqual(corrigido.declaracao.promessas);
  });

});

/**
 * #5781 (relatado por @TOSTES-LAB): a 1ª resposta do fechamento às vezes volta
 * VAZIA. A correção reenviava `''` como turno `assistant`, a Anthropic devolvia 400
 * ("text content blocks must be non-empty") e o 400, que não é recusa, subia na
 * hora — sem correção e sem reserva. Resposta vazia não tem o que mostrar ao modelo:
 * a correção vai sozinha, depois da instrução de fechamento (dois `user` seguidos).
 */
describe("1ª resposta vazia: a correção vai sem o turno do assistente (#5781)", () => {
  it.each([
    ["vazia", ""],
    ["só espaços", "  \n\t "],
  ])("⭐ %s: a 2ª chamada leva só a correção — nenhuma mensagem sem texto — e o conteúdo corrigido vale", async (_nome, vazio) => {
    const m = modelo(vazio, VALIDO);
    const r = await fecharOTurno({ pedir: m.pedir });

    expect(m.pedir).toHaveBeenCalledTimes(2);
    expect(m.chamadas[1]).toHaveLength(1);
    expect(m.chamadas[1]![0]!.role).toBe("user");
    expect(m.chamadas[1]![0]!.content).toContain("O JSON do fechamento foi recusado");
    for (const msg of m.chamadas[1]!) expect(msg.content.trim()).not.toBe("");
    expect(r.corrigido).toBe(true);
    expect(r.resposta.callId).toBe("call-2");
  });

  it("vazia duas vezes num modelo que não é o do agente: a reserva roda (antes, o 400 a pulava)", async () => {
    const m = modelo("", "");
    // O dublê faz o que a Anthropic faz: mensagem sem texto é 400, não recusa de formato.
    const pedir = vi.fn(async (extra: Extra) => {
      if (extra.some((msg) => msg.content.trim() === "")) throw new Error("messages: text content blocks must be non-empty");
      return { ...(await m.pedir(extra)), model: "barato" };
    });
    const reservaPedir = vi.fn(async () => ({ text: VALIDO, callId: "call-3", model: "agente" }));
    const r = await fecharOTurno({ pedir, reserva: { modelo: "agente", pedir: reservaPedir } });
    expect(reservaPedir).toHaveBeenCalledTimes(1);
    expect(r.resposta.callId).toBe("call-3");
  });

  it("o corpo que SAI para a Anthropic: sem bloco de texto vazio, e os dois `user` seguidos viram uma mensagem só", async () => {
    const corpos: Array<{ messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }> }> = [];
    const respostas = ["", VALIDO];
    const model = createAnthropic({
      apiKey: "chave-falsa-do-teste",
      fetch: async (_url, init) => {
        corpos.push(JSON.parse(String(init?.body)));
        const text = respostas[corpos.length - 1]!;
        return new Response(
          JSON.stringify({
            id: `msg_${corpos.length}`,
            type: "message",
            role: "assistant",
            model: "claude-sonnet-5-5",
            content: text ? [{ type: "text", text }] : [],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    })("claude-sonnet-5-5");

    // O mesmo formato do turno (`inbound-turn.ts`) e da comparação (`comparar-fechamentos.ts`):
    // conversa, instrução de fechamento, e a correção por último.
    const r = await fecharOTurno({
      pedir: async (extra) => {
        const res = await generateText({
          model,
          maxRetries: 0,
          messages: [
            { role: "user", content: "quero o produto" },
            { role: "assistant", content: "claro, te mando o link" },
            { role: "user", content: CHECKPOINT_INSTRUCTION },
            ...extra,
          ],
        });
        return { text: res.text };
      },
    });

    expect(r.corrigido).toBe(true);
    expect(corpos).toHaveLength(2);
    const mensagens = corpos[1]!.messages;
    for (const msg of mensagens) {
      for (const bloco of msg.content) if (bloco.type === "text") expect(bloco.text!.trim()).not.toBe("");
    }
    // Os papéis alternam: a correção junta-se à instrução na mesma mensagem `user`.
    expect(mensagens.map((msg) => msg.role)).toEqual(["user", "assistant", "user"]);
    expect(mensagens.at(-1)!.content.map((b) => b.text)).toEqual([CHECKPOINT_INSTRUCTION, expect.stringContaining("O JSON do fechamento foi recusado")]);
  });
});

/**
 * A RESERVA DE FORMATO: com um modelo de checkpoint diferente do modelo do agente
 * (binding no painel), a 2ª recusa vira uma 3ª chamada no modelo do agente — nunca
 * o turno inteiro repetido pela fila. Sem reserva, sem `model` ou com o próprio
 * modelo do agente recusando, o caminho é o de antes, byte a byte.
 */
describe("a reserva de formato do fechamento", () => {
  function noModelo(model: string | undefined, ...respostas: string[]) {
    const m = modelo(...respostas);
    const pedir = vi.fn(async (extra: Extra) => ({ ...(await m.pedir(extra)), ...(model ? { model } : {}) }));
    return { pedir, chamadas: m.chamadas };
  }

  it("⭐ duas recusas no modelo do ponto: a 3ª chamada vai ao modelo do agente, sem as respostas recusadas, e o conteúdo dela vale", async () => {
    const ponto = noModelo("barato", COM_CHAVE_A_MAIS, COM_CHAVE_A_MAIS);
    const reservaPedir = vi.fn(async () => ({ text: VALIDO, callId: "call-3", model: "agente" }));
    const log = { warn: vi.fn() };
    const r = await fecharOTurno({ pedir: ponto.pedir, reserva: { modelo: "agente", pedir: reservaPedir }, log });

    expect(ponto.pedir).toHaveBeenCalledTimes(2);
    expect(reservaPedir).toHaveBeenCalledTimes(1);
    expect(reservaPedir).toHaveBeenCalledWith();
    expect(r.corrigido).toBe(true);
    expect(r.resposta.callId).toBe("call-3");
    expect(r.content.next_action).toBe("confirmar a entrega");
    // O log diz quem recusou e o problema — nunca o texto do modelo.
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.warn.mock.calls[1])).toContain("barato");
    expect(JSON.stringify(log.warn.mock.calls[1])).not.toContain("resumo");
  });

  it("o ajuste (link da reunião) vale também na reserva", async () => {
    const comLink = JSON.stringify({ ...JSON.parse(VALIDO), rolling_summary: "Reunião em https://meet.google.com/abc-defg-hij" });
    const ponto = noModelo("barato", COM_CHAVE_A_MAIS, COM_CHAVE_A_MAIS);
    const r = await fecharOTurno({
      pedir: ponto.pedir,
      reserva: { modelo: "agente", pedir: async () => ({ text: comLink, callId: "call-3", model: "agente" }) },
      ajustar: tirarLinkDaReuniao,
    });
    expect(r.content.rolling_summary).not.toContain("meet.google.com");
    expect(r.content.rolling_summary).toContain("[link da reunião disponível na Agenda]");
  });

  it("cerca: quem recusou JÁ é o modelo do agente — nenhuma 3ª chamada, o erro sobe como antes", async () => {
    const ponto = noModelo("agente", COM_CHAVE_A_MAIS, COM_CHAVE_A_MAIS);
    const reservaPedir = vi.fn(async () => ({ text: VALIDO, callId: "call-3", model: "agente" }));
    await expect(fecharOTurno({ pedir: ponto.pedir, reserva: { modelo: "agente", pedir: reservaPedir } })).rejects.toThrow(
      FechamentoRecusado,
    );
    expect(reservaPedir).not.toHaveBeenCalled();
  });

  it("cerca: a reserva também recusada sobe o FechamentoRecusado dela", async () => {
    const ponto = noModelo("barato", COM_CHAVE_A_MAIS, COM_CHAVE_A_MAIS);
    await expect(
      fecharOTurno({ pedir: ponto.pedir, reserva: { modelo: "agente", pedir: async () => ({ text: "sem json nenhum", callId: "call-3", model: "agente" }) } }),
    ).rejects.toThrow("fechamento do turno sem JSON de checkpoint — run re-tentado pela fila");
  });

  it("cerca: falha do fornecedor na 1ª chamada sobe na hora, sem correção nem reserva", async () => {
    const pedir = vi.fn(async (): Promise<{ text: string; callId: string; model: string }> => {
      throw new Error("provider 503");
    });
    const reservaPedir = vi.fn(async () => ({ text: VALIDO, callId: "call-3", model: "agente" }));
    await expect(fecharOTurno({ pedir, reserva: { modelo: "agente", pedir: reservaPedir } })).rejects.toThrow("provider 503");
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(reservaPedir).not.toHaveBeenCalled();
  });

  it("cerca: resposta sem `model` — o comportamento de hoje, o erro sobe", async () => {
    const ponto = noModelo(undefined, COM_CHAVE_A_MAIS, COM_CHAVE_A_MAIS);
    const reservaPedir = vi.fn(async () => ({ text: VALIDO, callId: "call-3", model: "agente" }));
    await expect(fecharOTurno({ pedir: ponto.pedir, reserva: { modelo: "agente", pedir: reservaPedir } })).rejects.toThrow(
      FechamentoRecusado,
    );
    expect(reservaPedir).not.toHaveBeenCalled();
  });

  it("o turno passa a reserva com o modelo do agente e a chamada marcada como reserva de formato", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(fonte).toMatch(/reserva:\s*agentConfig !== null\s*\?\s*\{ modelo: agentConfig\.model, pedir: \(\) => pedirOFechamento\(\[\], true\) \}/);
    expect(fonte).toContain("...(reservaDeFormato ? { reservaDeFormato } : {}),");
    expect(fonte).toContain("ajustar: tirarLinkDaReuniao,");
  });
});
