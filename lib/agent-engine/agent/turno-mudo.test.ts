// @vitest-environment node
import { generateText, stepCountIs, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { criarEncerramentoSemResposta, correcaoTerminouSemDecisao, PASSOS_DA_CORRECAO } from "./turno-mudo";
import { criarColetorDeFerramentas, envolverFerramentasComTraco } from "./traco-do-turno";

const uso = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const texto = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: uso,
  warnings: [],
});
const chamada = (toolName: string, input: object, toolCallId = toolName) => ({
  type: "tool-call" as const, toolCallId, toolName, input: JSON.stringify(input),
});
const ferramentas = (...content: ReturnType<typeof chamada>[]) => ({
  content,
  finishReason: { unified: "tool-calls" as const, raw: undefined },
  usage: uso,
  warnings: [],
});

// O SDK real interpreta argumentos, executa ferramentas e decide se outro passo
// pode começar. Nenhuma operação de banco, CRM ou canal está disponível aqui.
describe("decisão explícita da correção do turno mudo", () => {
  it.each(["off", "shadow"])("silêncio explícito encerra no primeiro passo com parada após envio %s, sem escritas", async () => {
    const encerrar = criarEncerramentoSemResposta(() => 0);
    const coletor = criarColetorDeFerramentas();
    const escrever = vi.fn(async () => ({ ok: true }));
    const model = new MockLanguageModelV3({
      doGenerate: async (opcoes) => {
        expect(opcoes.toolChoice).toEqual({ type: "auto" });
        return ferramentas(chamada("finish_without_reply", { reason: "acknowledgement_only" }));
      },
    });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Obrigado, até mais." }],
      tools: {
        ...envolverFerramentasComTraco({ finish_without_reply: encerrar.ferramenta }, coletor),
        send_message: tool({ inputSchema: z.object({ body: z.string() }), execute: escrever }),
        crm_write: tool({ inputSchema: z.object({}), execute: escrever }),
        request_human_handoff: tool({ inputSchema: z.object({}), execute: escrever }),
      },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(result.steps).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(encerrar.declarado()).toBe(true);
    expect(encerrar.motivo()).toBe("acknowledgement_only");
    expect(result.toolResults[0]?.output).toEqual({ ok: true, decision: "no_reply", reason: "acknowledgement_only" });
    expect(escrever).not.toHaveBeenCalled();
    expect(coletor.listar()).toEqual([
      { nome: "finish_without_reply", estado: "ok", erro: null, duracao_ms: expect.any(Number) },
    ]);
  });

  it("texto solto do provedor retorna sem lançar e é omissão, não silêncio nem envio", async () => {
    const encerrar = criarEncerramentoSemResposta(() => 0);
    const enviar = vi.fn(async () => ({ ok: true }));
    const model = new MockLanguageModelV3({ doGenerate: async (opcoes) => {
      expect(opcoes.toolChoice).toEqual({ type: "auto" });
      return texto("O preço é 85,50; já respondi ao cliente.");
    } });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Qual é o preço?" }],
      tools: {
        finish_without_reply: encerrar.ferramenta,
        send_message: tool({ inputSchema: z.object({ body: z.string() }), execute: enviar }),
      },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(result.finishReason).toBe("stop");
    expect(correcaoTerminouSemDecisao({
      tentativasAntesDaCorrecao: 0,
      enviadas: enviar.mock.calls.length,
      candidatos: 0,
      silencioDeclarado: encerrar.declarado(),
    })).toBe(true);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(encerrar.declarado()).toBe(false);
    expect(encerrar.motivo()).toBeNull();
    expect(enviar).not.toHaveBeenCalled();
  });

  it("consulta na primeira etapa não exige ferramenta depois, nem declara uma resposta que não saiu", async () => {
    const encerrar = criarEncerramentoSemResposta(() => 0);
    const consultar = vi.fn(async () => ({ valor: 85.50 }));
    const enviar = vi.fn(async () => ({ ok: true }));
    const model = new MockLanguageModelV3({ doGenerate: [
      ferramentas(chamada("consultar", {})),
      texto("O preço é 85,50."),
    ] });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Qual o preço?" }],
      tools: {
        consultar: tool({ inputSchema: z.object({}), execute: consultar }),
        send_message: tool({ inputSchema: z.object({ body: z.string() }), execute: enviar }),
        finish_without_reply: encerrar.ferramenta,
      },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(model.doGenerateCalls.map((c) => c.toolChoice)).toEqual([{ type: "auto" }, { type: "auto" }]);
    expect(result.finishReason).toBe("stop");
    expect(consultar).toHaveBeenCalledTimes(1);
    expect(enviar).not.toHaveBeenCalled();
    expect(encerrar.declarado()).toBe(false);
  });

  it("tentativa vetada dentro da correção impede declarar silêncio", async () => {
    const encerrar = criarEncerramentoSemResposta(() => 1);
    const model = new MockLanguageModelV3({ doGenerate: [
      ferramentas(chamada("finish_without_reply", { reason: "conversation_closed" })),
      texto("Sem resposta."),
    ] });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Resposta anterior vetada; corrija." }],
      tools: { finish_without_reply: encerrar.ferramenta },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]?.toolResults[0]?.output).toMatchObject({ ok: false, error: { code: "reply_already_attempted" } });
    expect(encerrar.declarado()).toBe(false);
    expect(encerrar.motivo()).toBeNull();
  });

  it("declaração e envio vetado no mesmo passo não abafam a tentativa paralela", async () => {
    let tentativas = 0;
    const encerrar = criarEncerramentoSemResposta(() => tentativas);
    const envioVetado = vi.fn(async () => {
      tentativas += 1;
      return { ok: false, error: { code: "agenda_stall" } };
    });
    const model = new MockLanguageModelV3({ doGenerate: [
      ferramentas(
        chamada("finish_without_reply", { reason: "conversation_closed" }),
        chamada("send_message", { body: "Confirmado sem executar a agenda." }),
      ),
      texto("Sem resposta."),
    ] });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Mude meu horário." }],
      tools: {
        finish_without_reply: encerrar.ferramenta,
        send_message: tool({ inputSchema: z.object({ body: z.string() }), execute: envioVetado }),
      },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(envioVetado).toHaveBeenCalledTimes(1);
    expect(result.steps).toHaveLength(2);
    expect(encerrar.declarado()).toBe(false);
    expect(encerrar.motivo()).toBeNull();
  });

  it("motivo livre é recusado pelo schema, sem registrar texto arbitrário", async () => {
    const encerrar = criarEncerramentoSemResposta(() => 0);
    const model = new MockLanguageModelV3({ doGenerate: [
      ferramentas(chamada("finish_without_reply", { reason: "texto livre que não deve virar motivo" })),
      texto("Fim."),
    ] });
    const result = await generateText({
      model,
      messages: [{ role: "user", content: "Obrigado." }],
      tools: { finish_without_reply: encerrar.ferramenta },
      stopWhen: [stepCountIs(PASSOS_DA_CORRECAO), () => encerrar.declarado()],
    });
    expect(result.steps[0]?.toolCalls[0]?.invalid).toBe(true);
    expect(encerrar.declarado()).toBe(false);
    expect(encerrar.motivo()).toBeNull();
  });
});


describe("omissão da correção respeita os controles de silêncio", () => {
  const semResposta = {
    tentativasAntesDaCorrecao: 0,
    enviadas: 0,
    candidatos: 0,
    silencioDeclarado: false,
  };

  it("ausência de envio e decisão, sem tentativa anterior, é falha mensurável", () => {
    expect(correcaoTerminouSemDecisao(semResposta)).toBe(true);
  });

  it.each([
    ["#2938/#4665: veto anterior e silêncio normal na correção", { tentativasAntesDaCorrecao: 1 }],
    ["resposta entregue", { enviadas: 1 }],
    ["candidato da prévia", { candidatos: 1 }],
    ["decisão explícita", { silencioDeclarado: true }],
  ])("%s não é omissão", (_nome, mudanca) => {
    expect(correcaoTerminouSemDecisao({ ...semResposta, ...mudanca })).toBe(false);
  });
});
