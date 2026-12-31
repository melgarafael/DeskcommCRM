/**
 * O CLIMA LÊ A MENSAGEM SOZINHA, ENTÃO UMA RESPOSTA CURTA AO AGENTE PARECE
 * FRIEZA (issue #5561).
 *
 * ─── O defeito ─────────────────────────────────────────────────────────────
 *
 * O worker mandava a `classificarComLlm` só `message.body`. O modelo recebia
 * "Nao" sem saber que a equipe tinha acabado de perguntar "Você já é nosso
 * cliente?": a resposta seca e negativa era lida como irritação com o
 * atendimento, caía abaixo do limiar e a conversa passava para a equipe no meio
 * do roteiro. A nota 0,15 do relato da issue não é reproduzida aqui — o
 * classificador é um modelo e não roda neste teste.
 *
 * ─── O que este teste prende ───────────────────────────────────────────────
 *
 * A FUNÇÃO que monta o prompt de entrada (`montarPromptDoClima`). Ela é o único
 * insumo novo que o repositório controla: com contexto, o modelo passa a ver a
 * última fala da equipe e a regra de que responder o que foi perguntado é
 * neutro; sem contexto, o prompt tem de ser o corpo, byte a byte — a regressão
 * que protege toda conversa sem turno anterior (primeira mensagem do contato,
 * conversa começada pela equipe, consulta que falhou).
 *
 * As FAIXAS de nota e as âncoras do #2209 não são tocadas por esta mudança e
 * continuam presas pelo teste vizinho
 * (`prompt-de-sentimento-separa-relato-de-hostilidade.test.ts`); aqui só se
 * confere que elas seguem inteiras no system prompt, para que ninguém as
 * reescreva "de passagem" ao mexer no bloco de contexto.
 *
 * O caminho do worker (buscar a última `outbound` e passá-la ao classificador)
 * NÃO está coberto aqui: exigiria um admin falso completo, e o deste repositório
 * (`clima-da-conversa-no-worker.test.ts`) não é barato de reaproveitar. Fica
 * coberto pelo unitário da função — declarado no PR.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_SENTIMENT_THRESHOLD,
  montarPromptDoClima,
  SENTIMENT_SYSTEM_PROMPT,
} from "@/lib/ai/prompts/sentiment";

/** O caso da issue: resposta curta e negativa a uma pergunta de sim/não. */
const MENSAGEM = "Nao";
const PERGUNTA = "Você já é nosso cliente?";

describe("sem contexto o prompt é o corpo, byte a byte", () => {
  it("a mensagem usada no teste não é vazia (senão a igualdade passaria sem olhar nada)", () => {
    expect(MENSAGEM.trim().length).toBeGreaterThan(0);
    expect(PERGUNTA.trim().length).toBeGreaterThan(0);
    expect(PERGUNTA).not.toBe(MENSAGEM);
  });

  it("sem segundo argumento devolve o corpo inteiro", () => {
    expect(montarPromptDoClima(MENSAGEM)).toBe(MENSAGEM);
  });

  it("contexto ausente, nulo ou vazio devolve o corpo inteiro", () => {
    const contextos = [
      null,
      undefined,
      {},
      { perguntaDoAgente: null },
      { perguntaDoAgente: "" },
      { perguntaDoAgente: "   " },
      { perguntaDoAgente: "\n\t " },
    ];
    for (const contexto of contextos) {
      expect(montarPromptDoClima(MENSAGEM, contexto)).toBe(MENSAGEM);
    }
  });

  it("sem contexto não sobra bloco de contexto no prompt", () => {
    expect(montarPromptDoClima(MENSAGEM)).not.toContain("Contexto da conversa");
    expect(montarPromptDoClima(MENSAGEM, { perguntaDoAgente: "  " })).not.toContain(
      "Contexto da conversa",
    );
  });
});

describe("com contexto, o prompt mostra a pergunta e a regra da resposta curta", () => {
  const comContexto = montarPromptDoClima(MENSAGEM, { perguntaDoAgente: PERGUNTA });

  it("a mensagem medida continua sendo o começo do prompt", () => {
    expect(comContexto.startsWith(MENSAGEM)).toBe(true);
    expect(comContexto).not.toBe(MENSAGEM);
  });

  it("traz a última fala do agente, inteira", () => {
    expect(comContexto).toContain(PERGUNTA);
    expect(comContexto).toContain("fala da equipe");
  });

  it("traz a regra explícita do sim/não/não sei", () => {
    expect(comContexto).toContain('"sim"');
    expect(comContexto).toContain('"não"');
    expect(comContexto).toContain('"não sei"');
  });

  it("a regra diz que responder o que foi perguntado é neutro", () => {
    expect(comContexto).toMatch(/neutr[ao]/i);
    expect(comContexto).toMatch(/n[ãa]o [ée] hostilidade/i);
  });

  it("pergunta com espaços em volta entra aparada e sem bloco vazio", () => {
    const p = montarPromptDoClima(MENSAGEM, { perguntaDoAgente: `  ${PERGUNTA}\n` });
    expect(p).toContain(PERGUNTA);
    expect(p).not.toContain(`"""\n\n"""`);
    expect(p).not.toContain(`  ${PERGUNTA}`);
  });
});

describe("a régua de notas não foi reescrita", () => {
  it("as faixas 0.0–0.2 e 0.2–0.4 seguem intactas no system prompt", () => {
    expect(SENTIMENT_SYSTEM_PROMPT).toMatch(/^-\s*0\.0–0\.2:/m);
    expect(SENTIMENT_SYSTEM_PROMPT).toMatch(/^-\s*0\.2–0\.4:/m);
    expect(SENTIMENT_SYSTEM_PROMPT).toContain("hostilidade aberta");
    expect(SENTIMENT_SYSTEM_PROMPT).toContain("irritação com o atendimento");
  });

  it("o limiar padrão continua o mesmo que corta essas faixas", () => {
    expect(DEFAULT_SENTIMENT_THRESHOLD).toBe(0.3);
  });

  it("o contexto não inventa faixa de nota nem muda o limiar", () => {
    const p = montarPromptDoClima(MENSAGEM, { perguntaDoAgente: PERGUNTA });
    expect(p).not.toMatch(/^-\s*\d\.\d–\d\.\d:/m);
    expect(p).not.toContain("threshold");
  });
});
