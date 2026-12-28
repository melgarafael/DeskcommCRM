/**
 * A ASSINATURA DO CHATGPT ENXERGA IMAGEM (#6296).
 *
 * O registro de capacidades só conhecia `anthropic`, `openai` e `google`. Com o
 * ponto "Ver a imagem do cliente" apontado para `openai-assinatura`, a
 * capacidade era "desconhecida" e caía no catálogo (`doCatalogo ?? false`),
 * então o agente deixava de ler as fotos e a tela não avisava.
 *
 * O runtime da assinatura é o mesmo `@ai-sdk/openai` falando `/v1/responses`,
 * que aceita imagem como parte nativa quando a `openai` aceita. Por isso a
 * entrada no registro tem de responder visão como a `openai` — e o registro
 * precisa dizer que CONHECE a assinatura, para o motor não cair no catálogo.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { capacidadeEhConhecida, modelCapabilities } from "@/lib/agent-engine/edge/llm/capabilities";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

describe("registro de capacidades — openai-assinatura enxerga imagem", () => {
  it("conhece o provedor e responde visão igual à openai", () => {
    expect(PROVEDOR_POR_ASSINATURA).toBe("openai-assinatura");
    expect(capacidadeEhConhecida("openai-assinatura", "gpt-5.6-sol")).toBe(true);
    expect(modelCapabilities("openai-assinatura", "gpt-5.6-sol")).toEqual(
      modelCapabilities("openai", "gpt-5.6-sol"),
    );
    expect(modelCapabilities("openai-assinatura", "gpt-5.6-sol").image).toBe(true);
  });

  it("não é tratado como provedor desconhecido nem em modelo text-only", () => {
    // Controle: a entrada nova é da assinatura, e a deny-list continua valendo.
    expect(modelCapabilities("openai-assinatura", "text-embedding-3-large").image).toBe(false);
    expect(capacidadeEhConhecida("provedor-que-nao-existe", "gpt-5.6-sol")).toBe(false);
  });

  it("a tela de Provedores avisa com texto visível quando o ponto escolhido não enxerga", () => {
    const fonte = readFileSync("app/app/ai/providers/_components/PainelDeProvedores.tsx", "utf8");
    expect(fonte, "o cartão do ponto perdeu o aviso de visão").toMatch(/ponto\.exige\.imagem/);
    expect(fonte, "o aviso de visão não é texto visível com role=alert").toMatch(
      /function AvisoDeVisao[\s\S]*?role="alert"[\s\S]*?data-testid=\{`aviso-visao-/,
    );
    expect(fonte, "o aviso não deve desabilitar o Salvar").not.toMatch(
      /disabled=\{[^}]*supports_vision/,
    );
  });
});
