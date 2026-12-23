import { z } from "zod";

import { NUMERO_DE_DESTINO, normalizarNumeroDeDestino } from "@/lib/voip/numero-de-destino";

export const createCallSchema = z.object({
  toNumber: z
    .string()
    .transform(normalizarNumeroDeDestino)
    .pipe(
      z
        .string()
        .regex(NUMERO_DE_DESTINO, 'Use só dígitos, com "+" opcional no começo (8 a 15 dígitos).'),
    ),
  leadId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  /**
   * Número (DID) da ORGANIZAÇÃO por onde a ligação sai — só o ID. O número em
   * si nunca vem do corpo: a rota lê `phone_numbers` com o escopo da
   * organização (`lib/voip/numero-de-saida.ts`). Sem ele, o caller ID segue
   * sendo o da instalação (`VOIP_DEFAULT_CALLER_ID`).
   */
  fromNumberId: z.string().uuid().optional(),
  mode: z.enum(["ai", "human"]).default("ai"),
});

export const listCallsQuerySchema = z.object({
  direction: z.enum(["outbound", "inbound"]).optional(),
  status: z
    .enum(["ringing", "in_progress", "completed", "no_answer", "busy", "failed", "canceled"])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  page: z.coerce.number().int().min(1).max(100000).optional(),
  order_dir: z.enum(["asc", "desc"]).default("desc"),
});
