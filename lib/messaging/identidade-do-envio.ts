/**
 * A IDENTIDADE DO ENVIO PEDIDO COM CHAVE DE IDEMPOTÊNCIA.
 *
 * A reserva de `lib/api/idempotency.ts` vale 60 s: se o processo cai no meio do
 * envio, ou se o canal demora mais que isso, a retentativa com a mesma chave
 * volta a executar. Para um envio isso é a mesma mensagem duas vezes no
 * aparelho do cliente. Aqui a chave vira o próprio `messages.id`: a segunda
 * execução esbarra na linha da primeira, e o handler a devolve sem chamar o
 * canal (`envioAgendadoIdempotente`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { hashDoCorpo, TTL_MS } from "@/lib/api/idempotency";
import { uuidV5 } from "@/lib/automation/actions/call-webhook";

const NAMESPACE_DO_ENVIO_COM_CHAVE = "5c0f0a52-6a0e-4d0a-9a57-1f3f5b0c7e21";

export async function identidadeDoEnvioComChave(
  db: SupabaseClient,
  pedido: {
    organizationId: string;
    endpoint: string;
    chave: string | null | undefined;
    corpo: unknown;
  },
): Promise<{ internalMessageId: string; envioAgendadoIdempotente: true } | Record<string, never>> {
  if (!pedido.chave) return {};
  // O corpo entra: a mesma chave com outro corpo é outra operação (ou o 409 de cima).
  const id = uuidV5(
    [pedido.organizationId, pedido.endpoint, pedido.chave, hashDoCorpo(pedido.corpo)].join(":"),
    NAMESPACE_DO_ENVIO_COM_CHAVE,
  );
  // Depois das 24 h da chave o mesmo pedido é operação nova, e a linha antiga
  // continua lá: sem identidade, o envio nasce com id próprio.
  const { data, error } = await db
    .from("messages")
    .select("created_at")
    .eq("organization_id", pedido.organizationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`identidade_do_envio_indisponivel: ${error.message}`);
  const criada = (data as { created_at?: string } | null)?.created_at;
  if (criada && Date.now() - Date.parse(criada) >= TTL_MS) return {};
  return { internalMessageId: id, envioAgendadoIdempotente: true };
}
