/**
 * O modelo sugere apenas o CONTEÚDO. O desenho é o mesmo construtor
 * validado dos modelos de follow-up nativos, evitando arestas inválidas.
 */
import { z } from "zod";
import { montarEscada } from "@/lib/followup/modelos/escada";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";

export const propostaSchema = z.strictObject({
  explicacao: z.string().trim().min(1).max(350),
  toques: z
    .array(
      z.strictObject({
        espera_minutos: z.number().int().min(5).max(240),
        mensagem: z.string().trim().min(5).max(800),
        titulo: z.string().trim().min(1).max(60),
      }),
    )
    .min(1)
    .max(3),
  resposta_positiva: z.strictObject({
    rotulo: z.string().trim().min(1).max(40),
    palavra_chave: z.string().trim().min(1).max(100),
  }),
});
export type PropostaDeFluxo = z.infer<typeof propostaSchema>;

export function desenharProposta(proposta: PropostaDeFluxo) {
  const p = propostaSchema.parse(proposta);
  const graph = montarEscada({
    toques: p.toques.map((t) => ({
      rotulo: t.titulo,
      texto: t.mensagem,
      esperaAntesMs: t.espera_minutos * 60_000,
    })),
    prazoDeRespostaMs: 30 * 60_000,
    sim: { rotulo: p.resposta_positiva.rotulo, padrao: p.resposta_positiva.palavra_chave },
    notaDeResposta:
      "O contato respondeu. A equipe deve assumir a conversa conforme a política configurada.",
  });
  const parsed = flowGraphSchema.safeParse(graph);
  if (!parsed.success) throw new Error("grafo_invalido");
  const publicavel = validateFlowForPublish(parsed.data);
  if (!publicavel.ok) throw new Error("grafo_nao_publicavel");
  return parsed.data;
}
