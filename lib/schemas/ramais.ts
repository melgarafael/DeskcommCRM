import { z } from "zod";

/** Quem atende o ramal. O mesmo vocabulário do CHECK de `voip_ramais.quem_atende`. */
export const QUEM_ATENDE = ["pessoa", "pessoa_depois_ia", "ia_depois_pessoa", "ia"] as const;
export type QuemAtende = (typeof QUEM_ATENDE)[number];

export const salvarRamalSchema = z
  .object({
    ramal: z.string().trim().regex(/^[0-9]{2,10}$/, "O ramal tem de 2 a 10 números."),
    username: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._+-]{1,100}$/, "Use letras, números, ponto, hífen, + ou sublinhado."),
    // Sem trim: espaço no fim pode ser parte da senha. Quebra de linha nunca é.
    password: z
      .string()
      .min(4, "A senha é curta demais.")
      .max(200)
      .regex(/^[^\r\n]+$/, "A senha não pode ter quebra de linha.")
      .optional(),
    is_active: z.boolean().default(true),
    quem_atende: z.enum(QUEM_ATENDE).default("pessoa"),
    /** Nulo = o agente de voz padrão da empresa. */
    ai_agent_id: z.string().uuid().nullable().default(null),
  })
  .strict();
export type SalvarRamal = z.infer<typeof salvarRamalSchema>;
