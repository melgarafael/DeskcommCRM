import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { timingSafeStringEqual } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const PROTOCOLO = "1";
const TAMANHO_MINIMO = 32;

export type PortaDoExecutor = { ok: true; requestId: string; admin: SupabaseClient } | { ok: false; response: Response };

/**
 * Quem chama é o contêiner do executor, com o segredo próprio dele. Sem segredo configurado, ou sem o
 * módulo na instalação, a rota não existe.
 */
export async function abrirPortaDoExecutor(req: Request): Promise<PortaDoExecutor> {
  const requestId = randomUUID();
  const recusar = (codigo: string, mensagem: string, status: number): PortaDoExecutor => ({
    ok: false,
    response: fail(codigo, mensagem, status, { requestId }),
  });
  const segredo = env.TRABALHADORES_SECRET;
  if (segredo.length < TAMANHO_MINIMO) return recusar("not_found", "Not found.", 404);
  const autorizacao = req.headers.get("authorization") ?? "";
  const recebido = autorizacao.startsWith("Bearer ") ? autorizacao.slice(7) : "";
  if (!timingSafeStringEqual(recebido, segredo)) return recusar("unauthenticated", "Invalid executor secret.", 401);
  if (req.headers.get("x-trabalhadores-protocolo") !== PROTOCOLO) {
    return recusar("trabalhadores_protocol_unsupported", "Unsupported executor protocol.", 426);
  }
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "trabalhadores"))) return recusar("not_found", "Not found.", 404);
  return { ok: true, requestId, admin };
}

/** Uma rota do protocolo: porta, corpo conferido e resposta 200, que é a única que o executor aceita. */
export async function atenderExecutor<S extends z.ZodType>(
  req: Request,
  schema: S,
  executar: (admin: SupabaseClient, corpo: z.output<S>, requestId: string) => Promise<Record<string, unknown>>,
): Promise<Response> {
  const porta = await abrirPortaDoExecutor(req);
  if (!porta.ok) return porta.response;
  const { requestId, admin } = porta;
  const lido = schema.safeParse(await req.json().catch(() => null));
  if (!lido.success) return fail("validation_error", "Invalid body.", 422, { requestId });
  try {
    return ok(await executar(admin, lido.data, requestId), { requestId });
  } catch (erro) {
    logger.error("[trabalhadores.executor] a rota falhou", {
      request_id: requestId,
      error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
    });
    return fail("internal_error", "Executor call failed.", 500, { requestId });
  }
}
