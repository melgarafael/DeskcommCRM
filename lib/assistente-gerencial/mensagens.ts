import { z } from "zod";

/** A saída do modelo volta no histórico; seu limite precisa comportar respostas
 * maiores que uma pergunta do operador. */
export const mensagensDoAssistenteSchema = z
  .array(
    z
      .strictObject({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(16_000),
      })
      .superRefine((mensagem, ctx) => {
        if (mensagem.role === "user" && mensagem.content.length > 1_500) {
          ctx.addIssue({
            code: "custom",
            path: ["content"],
            message: "Pergunta acima de 1.500 caracteres.",
          });
        }
      }),
  )
  .min(1)
  .max(12);

export function limitarRespostaDoAssistente(texto: string): string {
  if (texto.length <= 16_000) return texto;
  return `${texto.slice(0, 15_900)}\n\n[Resposta abreviada para manter a conversa. Peça detalhes numa nova pergunta.]`;
}

/** O contexto enviado ao modelo já usa os últimos doze turnos. A cópia
 * temporária mantém só texto, sem propostas de edição nem grafos do editor. */
export function historicoTemporarioCanvas<T extends { role: "user" | "assistant"; content: string }>(
  mensagens: readonly T[],
) {
  return mensagens.slice(-12).map(({ role, content }) => ({
    role,
    content: content.length > 2000 ? content.slice(0, 1999).replace(/[\uD800-\uDBFF]$/, "") + "…" : content,
  }));
}
