/**
 * A TELA NÃO PODE PROMETER O QUE O FABRICANTE PROÍBE.
 *
 * Três assinaturas aparecem como "o plano que a pessoa já paga": ChatGPT,
 * Gemini AI Pro e Claude Pro/Max. Só a primeira conecta pelo login — as outras
 * duas só funcionam por chave de API, por motivos diferentes e nenhum deles
 * óbvio para quem lê a tela.
 *
 * Este teste guarda três coisas, e cada uma já foi um jeito de errar:
 *
 *  1. **A classificação.** Se alguém reclassificar o Google como
 *     "conecta_pelo_login" (porque o plugin de terceiro faz isso com o
 *     client_id do Gemini CLI), a tela passa a prometer um botão que a rota não
 *     tem — e some a única frase que evita a compra errada.
 *  2. **A coerência com o catálogo.** Provedor que não existe em `PROVEDORES`
 *     nunca é escolhido na tela: a linha viraria texto morto ou quebraria o
 *     `find` do rótulo.
 *  3. **O mínimo de substância.** Entrada com `fonte` vazia volta a ser "ouvi
 *     dizer" — e a frase da tela é o que a pessoa lê antes de pagar o plano.
 */
import { describe, expect, it } from "vitest";

import { PROVEDORES } from "@/lib/ai/pontos/provedores";
import {
  ASSINATURA_DO_CONSUMIDOR,
  assinaturaConectaPeloLogin,
  assinaturaDoConsumidor,
} from "@/lib/ai/pontos/assinatura-do-consumidor";

describe("assinatura do consumidor × acesso de API", () => {
  it("só o ChatGPT conecta pelo login — é o único com programa de terceiro", () => {
    const porLogin = ASSINATURA_DO_CONSUMIDOR.filter(
      (linha) => linha.situacao === "conecta_pelo_login",
    ).map((linha) => linha.provider);

    // Sign in with ChatGPT é programa oficial (developers.openai.com/siwc).
    // Qualquer segundo nome aqui exige a mesma coisa: documentação do
    // fabricante permitindo login de plano em produto de terceiro.
    expect(porLogin).toEqual(["openai"]);
  });

  it("o Gemini pela assinatura do app é recusado por falta de cota de API", () => {
    expect(assinaturaDoConsumidor("google")?.situacao).toBe("sem_acesso_de_api");
  });

  it("o Claude por assinatura é recusado porque a Anthropic veda a terceiros", () => {
    // Doc de compliance: só roda em produto de terceiro quem autentica com
    // credencial PRÓPRIA, sem intermediação; e o token OAuth de plano
    // Free/Pro/Max em outro produto passou a ser vedado em 20/02/2026.
    expect(assinaturaDoConsumidor("anthropic")?.situacao).toBe("proibida_a_terceiros");
  });

  it("todo provedor da tabela existe no catálogo que a tela oferece", () => {
    const ids = new Set(PROVEDORES.map((p) => p.id));
    for (const linha of ASSINATURA_DO_CONSUMIDOR) {
      expect(ids.has(linha.provider), `${linha.provider} não está em PROVEDORES`).toBe(true);
    }
  });

  it("provedor sem plano de consumidor não inventa aviso", () => {
    // OpenRouter, DeepSeek, gateway próprio: a tela fica quieta. Aviso em tudo
    // ensina a ignorar aviso.
    expect(assinaturaDoConsumidor("openrouter")).toBeNull();
    expect(assinaturaDoConsumidor("custom")).toBeNull();
    expect(assinaturaDoConsumidor("")).toBeNull();
    expect(assinaturaDoConsumidor(null)).toBeNull();
    expect(assinaturaDoConsumidor(undefined)).toBeNull();
  });

  it("a frase e a fonte são a parte visível — vazias, o aviso não avisa", () => {
    for (const linha of ASSINATURA_DO_CONSUMIDOR) {
      expect(linha.texto.trim().length).toBeGreaterThan(20);
      expect(linha.planos.trim().length).toBeGreaterThan(0);
      expect(linha.fonte).toMatch(/^https:\/\//);
      // A fonte tem de ser o fabricante, não um atalho de busca.
      expect(new URL(linha.fonte).hostname).not.toBe("www.google.com");
    }
  });

  it("a pergunta 'conecta pelo login?' responde igual ao ChatGPT do catálogo", () => {
    expect(assinaturaConectaPeloLogin("openai")).toBe(true);
    expect(assinaturaConectaPeloLogin("google")).toBe(false);
    expect(assinaturaConectaPeloLogin("anthropic")).toBe(false);
    expect(assinaturaConectaPeloLogin("openrouter")).toBe(false);
  });
});
