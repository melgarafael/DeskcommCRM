/**
 * Schemas da API de reservas da hotelaria (T4). O corpo do POST é
 * `{ propriedade_id } & ReservaCanonica`: o `propriedade_id` é validado aqui e o
 * resto vai para a ingestão, que valida contra o contrato e responde por campo.
 */
import { z } from "zod";

import { STATUS_CANONICOS } from "@/lib/hotelaria/contrato";

const DATA = /^\d{4}-\d{2}-\d{2}$/;

export const corpoDaReservaSchema = z.looseObject({ propriedade_id: z.uuid() });

export const consultaDeReservasSchema = z.object({
  propriedade_id: z.uuid().optional(),
  status: z.enum(STATUS_CANONICOS).optional(),
  chegada_de: z.string().regex(DATA).optional(),
  chegada_ate: z.string().regex(DATA).optional(),
  contato_id: z.uuid().optional(),
  /** `chegada` (padrão, da mais antiga) ou `-chegada` (da mais recente: o bloco da conversa, T7). */
  ordem: z.enum(["chegada", "-chegada"]).default("chegada"),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** O cursor: a chave da última linha da página (chegada, id), opaca para quem chama. */
const cursorSchema = z.object({ c: z.string().regex(DATA), i: z.uuid() });
export type CursorDeReservas = z.infer<typeof cursorSchema>;

export function codificarCursor(c: CursorDeReservas): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

/** `null` = cursor adulterado ou de outro formato: a rota responde 400 `invalid_cursor`. */
export function decodificarCursor(bruto: string): CursorDeReservas | null {
  try {
    const r = cursorSchema.safeParse(JSON.parse(Buffer.from(bruto, "base64url").toString("utf8")));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** As colunas que a API devolve. Nada da propriedade (segredo, credencial) passa por aqui. */
export const COLUNAS_DA_RESERVA =
  "id, organization_id, propriedade_id, external_id, contact_id, lead_id, status, chegada, saida, adultos, criancas, quarto, tipo_de_quarto, valor_total_cents, valor_em_aberto_cents, currency, canal, observacoes, versao_externa, checkin_em, checkout_em, cancelada_em, created_at, updated_at";
