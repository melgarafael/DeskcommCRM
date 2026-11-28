import { describe, expect, it } from "vitest";
import { desenharProposta, propostaSchema } from "@/lib/assistente-gerencial/fluxo";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";

const exemplo = {
  explicacao: "Acompanhar orçamento sem insistir após a resposta.",
  toques: [
    {
      espera_minutos: 30,
      titulo: "Primeiro contato",
      mensagem: "Olá! Conseguiu avaliar o orçamento que enviamos?",
    },
    {
      espera_minutos: 120,
      titulo: "Segundo contato",
      mensagem: "Posso ajudar com alguma dúvida sobre a proposta?",
    },
  ],
  resposta_positiva: { rotulo: "Tem interesse", palavra_chave: "sim" },
} as const;

describe("assistente de follow-up — sem publicação automática", () => {
  it("reaproveita o gerador nativo e monta um grafo publicável", () => {
    const proposta = propostaSchema.parse(exemplo);
    const grafo = desenharProposta(proposta);
    expect(flowGraphSchema.safeParse(grafo).success).toBe(true);
    expect(validateFlowForPublish(grafo).ok).toBe(true);
    expect(grafo.nodes.filter((n) => n.type === "action")).toHaveLength(2);
    expect(grafo.nodes.filter((n) => n.type === "trigger")).toHaveLength(1);
  });
  it("limita os toques e proíbe espera menor que cinco minutos", () => {
    expect(
      propostaSchema.safeParse({ ...exemplo, toques: Array(4).fill(exemplo.toques[0]) }).success,
    ).toBe(false);
    expect(
      propostaSchema.safeParse({
        ...exemplo,
        toques: [{ ...exemplo.toques[0], espera_minutos: 1 }],
      }).success,
    ).toBe(false);
  });
});
