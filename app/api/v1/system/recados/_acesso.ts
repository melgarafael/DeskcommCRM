/**
 * O que as cinco rotas de `/api/v1/system/recados` têm em comum (desenho: C12).
 *
 * Quem não passa em `podeVerRecados` — inclusive todos, com o canal dormente —
 * recebe o 403 `forbidden` que as rotas da instalação dão a quem não é dono do
 * servidor, antes de qualquer leitura ou busca. A escrita cobra ainda a régua de
 * `requirePlatformAdminEscrita` (escopo `full` e sessão sem dívida de MFA), a
 * mesma de `escritaDeAdminOuRecusa`.
 *
 * `requireSupportWrite()` NÃO mora aqui: o gate `suporte-cobertura-de-efeitos`
 * a cobra no corpo de cada handler.
 */
import type { NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
} from "@/lib/auth/requirePlatformAdmin";
import { loadAuthUser } from "@/lib/auth/server";
import { logger } from "@/lib/logger";
import { podeVerRecados } from "@/lib/recados/quem-ve";

const SO_O_DONO = "Só o dono do servidor vê os recados.";

export type Acesso = { readonly userId: string; readonly requestId?: string } | { readonly recusa: Response };

export function requestIdDe(req: NextRequest): string | undefined {
  return req.headers.get("x-request-id") ?? undefined;
}

/** Leitura: sessão + `podeVerRecados`. */
export async function acessoAosRecados(requestId?: string): Promise<Acesso> {
  const user = await loadAuthUser();
  if (!user) return { recusa: fail("unauthenticated", "Faça login para continuar.", 401, { requestId }) };
  if (!podeVerRecados(user)) return { recusa: fail("forbidden", SO_O_DONO, 403, { requestId }) };
  return { userId: user.id, requestId };
}

/** Escrita: o mesmo, e a régua de escrita de platform admin. */
export async function escritaDosRecados(requestId?: string): Promise<Acesso> {
  const acesso = await acessoAosRecados(requestId);
  if ("recusa" in acesso) return acesso;
  try {
    await requirePlatformAdminEscrita();
  } catch (err) {
    return { recusa: falhaDaEscritaDePlatformAdmin(err, requestId, SO_O_DONO) };
  }
  return acesso;
}

/** Corpo que não passou no Zod: 400, nada gravado. */
export function corpoInvalido(details: unknown, requestId?: string): Response {
  return fail("validation_failed", "Pedido inválido.", 400, { requestId, details });
}

/** A escrita em `platform_config` falhou (`lib/recados/acoes.ts` devolveu `erro_interno`). */
export function falhaInterna(rota: string, requestId?: string): Response {
  logger.error("recados: a escrita falhou", { rota, requestId });
  return fail("internal_error", "Não consegui gravar agora. Tente de novo.", 500, { requestId });
}

/** Só chamada quando houve efeito — quem decide é a rota. */
export async function auditarRecados(
  action: Extract<AuditAction, `recados.${string}`>,
  acesso: { readonly userId: string; readonly requestId?: string },
  metadata: Record<string, unknown>,
): Promise<void> {
  await audit({
    action,
    actorUserId: acesso.userId,
    resourceType: "recados",
    requestId: acesso.requestId ?? null,
    metadata,
    actingAsPlatformAdmin: true,
  });
}
