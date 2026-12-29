/**
 * O AVISO DE QUEM VAI ATENDER (#7065) — `settings.aviso_de_quem_atende`.
 *
 * Quando uma pessoa assume a conversa, ou a recebe por transferência, o cliente
 * recebe uma frase curta escrita pela empresa: "Você será atendido por Ana."
 *
 * ─── Desligado de fábrica ───────────────────────────────────────────────────
 *
 * Só o `true` explícito liga, a régua da casa. Bloco ausente, torto ou com texto
 * vazio é desligado: ninguém passa a mandar mensagem ao cliente por atualizar.
 *
 * Este módulo é puro: a leitura e a escrita da configuração. Quem envia é
 * `avisar-quem-atende.ts`.
 */
import { z } from "zod";

/** A chave do bloco dentro de `organizations.settings`. */
export const CHAVE_DO_AVISO = "aviso_de_quem_atende";
/** O que a empresa escreve no texto para o nome entrar. */
export const VARIAVEL_DO_ATENDENTE = "{{atendente}}";
export const TAMANHO_DO_TEXTO_DO_AVISO = 500;

export const avisoEntradaSchema = z.strictObject({
  ativo: z.boolean(),
  texto: z
    .string()
    .trim()
    .min(1)
    .max(TAMANHO_DO_TEXTO_DO_AVISO)
    // Sem a variável a frase não diz quem atende, que é a única razão dela.
    .refine((texto) => texto.includes(VARIAVEL_DO_ATENDENTE)),
});
export type AvisoDeQuemAtende = z.infer<typeof avisoEntradaSchema>;

/** O aviso gravado, ou `null` (ausente ou inválido = desligado). Não lança. */
export function avisoDeQuemAtende(settings: unknown): AvisoDeQuemAtende | null {
  const bloco =
    settings !== null && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)[CHAVE_DO_AVISO]
      : undefined;
  const lido = avisoEntradaSchema.safeParse(bloco);
  return lido.success ? lido.data : null;
}

export function textoDoAviso(texto: string, nome: string): string {
  return texto.split(VARIAVEL_DO_ATENDENTE).join(nome);
}
