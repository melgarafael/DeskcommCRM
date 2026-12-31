import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ReservaPerdida, TTL_MS } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import type { Json } from "@/lib/database.types";

type ErroDoBanco = { message: string; code?: string; details?: string | null; hint?: string | null };

/**
 * A escrita da agenda. Com chave de idempotência reservada (`ctx.reserva`), o efeito e
 * o recibo entram no mesmo commit (`fn_agenda_com_recibo`): não existe compromisso
 * gravado sem recibo, e quem perdeu a reserva não grava nada. Sem chave, é a função
 * de sempre.
 */
export async function efeitoComRecibo(
  db: SupabaseClient,
  ctx: Pick<HandlerCtx, "organization_id" | "requestId" | "reserva" | "recusaEncerraAChave">,
  efeito: string,
  args: Record<string, unknown>,
  status: 200 | 201,
): Promise<{ data: unknown; error: ErroDoBanco | null }> {
  const { reserva } = ctx;
  if (!reserva) return db.rpc(efeito, { p_org: ctx.organization_id, ...args } as Record<string, Json>);

  const expiraEm = new Date(Date.now() + TTL_MS).toISOString();
  const { data, error } = await db.rpc("fn_agenda_com_recibo", {
    p_org: ctx.organization_id,
    p_recibo: {
      key: reserva.chave,
      endpoint: reserva.endpoint,
      reserved_until: reserva.expiraEm,
      expires_at: expiraEm,
      status,
      attach: reserva.anexo ?? {},
      ...(ctx.recusaEncerraAChave ? { exclusive: true } : {}),
    } as Json,
    p_efeito: efeito,
    p_args: args as Json,
  });
  if (error?.message === "idempotency_reservation_lost") throw new ReservaPerdida();
  if (error?.message === "idempotency_conflict") {
    throw new ApiError(409, "idempotency_conflict", undefined, ctx.requestId, "Esta chave de idempotência já foi usada em outra ação.");
  }
  if (!error) {
    reserva.expiraEm = expiraEm;
    reserva.concluida = true;
  }
  return { data, error };
}
