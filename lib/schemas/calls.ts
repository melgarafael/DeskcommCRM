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

/**
 * O aviso de um sistema de voz de FORA do CRM: a ligação que ele FEZ para um
 * contato terminou sem atendimento
 * (`POST /api/v1/voice/ligacao-feita-nao-atendida`).
 *
 * - `phone_e164`: o número chamado. É por ele que a rota acha o contato; não
 *   vai para o evento.
 * - `call_id`: o id da ligação no sistema de voz, texto opaco. É a chave da
 *   idempotência (o mesmo aviso repetido publica uma vez só).
 * - `ended_at`: quando a ligação terminou, ISO-8601 com fuso.
 *
 * `.strict()`: campo desconhecido é recusado, para que um sistema de voz que
 * mande mais do que isto (gravação, transcrição) ouça um "não" em vez de ver o
 * dado aceito em silêncio.
 */
export const ligacaoFeitaNaoAtendidaSchema = z
  .object({
    phone_e164: z.string().regex(/^\+\d{8,15}$/, "Telefone deve estar em formato E.164 (+15551234567)"),
    call_id: z.string().trim().min(1).max(200),
    ended_at: z.string().datetime({ offset: true }),
  })
  .strict();

export type LigacaoFeitaNaoAtendidaInput = z.infer<typeof ligacaoFeitaNaoAtendidaSchema>;
