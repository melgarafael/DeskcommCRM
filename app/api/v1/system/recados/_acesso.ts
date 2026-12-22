/**
 * O que as cinco rotas de `/api/v1/system/recados` têm em comum (desenho: C12).
 *
 * Quem não passa em `podeVerRecados` — inclusive todos, com o canal dormente —
 * recebe o 403 `forbidden` que as rotas da instalação dão a quem não é dono do
 * servidor, antes de qualquer leitura ou busca.
 *
 * São TRÊS usos, com duas réguas:
 *
 *  - LEITURA (o `GET`) e REGISTRO do que a tela mostrou (a estreia desenhada,
 *    fechada ou aberta; a faixa exibida ou encerrada; as marcas de visto e
 *    dispensado): `acessoAosRecados`. Sessão, `podeVerRecados` (platform admin de
 *    escopo `full`, fora de sessão de suporte) e nada além. O registro é
 *    contabilidade de exibição, não exercício de poder — e precisa passar para
 *    quem a leitura passa: o dono da instalação navega pelo dispositivo
 *    confiável, e com a régua estrita a faixa apareceria sem que o servidor
 *    soubesse que apareceu. As 24 h da estreia não começariam, e "uma vez por
 *    recado" não valeria.
 *  - ESCOLHA de quem administra (ligar e desligar as chaves; pedir para ver, que
 *    adianta a primeira busca): `escolhaDosRecados`, que soma a régua de
 *    `requirePlatformAdminEscrita` (a mesma de `escritaDeAdminOuRecusa`). Sessão
 *    sem a prova do segundo fator recebe 403 `mfa_required`, e a tela leva ao
 *    desafio.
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
import { loadAuthUser, mfaEmDivida } from "@/lib/auth/server";
import { logger } from "@/lib/logger";
import { podeVerRecados } from "@/lib/recados/quem-ve";

const SO_O_DONO = "Só o dono do servidor vê os recados.";

export type Acesso = { readonly userId: string; readonly requestId?: string } | { readonly recusa: Response };

export function requestIdDe(req: NextRequest): string | undefined {
  return req.headers.get("x-request-id") ?? undefined;
}

/**
 * Leitura e registro do que a tela mostrou: sessão + `podeVerRecados` + a régua
 * de sessão das telas (`mfaEmDivida`). Quem tem a verificação em duas etapas
 * passa com o código provado ou com o aparelho confiável; sessão só de senha
 * não lê nem registra — é a mesma porta que o layout cobra para desenhar a tela.
 */
export async function acessoAosRecados(requestId?: string): Promise<Acesso> {
  const user = await loadAuthUser();
  if (!user) return { recusa: fail("unauthenticated", "Faça login para continuar.", 401, { requestId }) };
  if (!podeVerRecados(user)) return { recusa: fail("forbidden", SO_O_DONO, 403, { requestId }) };
  if (await mfaEmDivida()) {
    return { recusa: fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId }) };
  }
  return { userId: user.id, requestId };
}

/**
 * A régua da escolha, para quem JÁ passou em `acessoAosRecados`. `null` = passou.
 * Separada porque `POST .../estreia` só sabe qual régua vale depois de ler o evento.
 */
export async function recusaDaEscolha(requestId?: string): Promise<Response | null> {
  try {
    await requirePlatformAdminEscrita();
    return null;
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId, SO_O_DONO);
  }
}

/** Escolha de quem administra: o acesso, e a régua de escrita de platform admin. */
export async function escolhaDosRecados(requestId?: string): Promise<Acesso> {
  const acesso = await acessoAosRecados(requestId);
  if ("recusa" in acesso) return acesso;
  const recusa = await recusaDaEscolha(requestId);
  return recusa ? { recusa } : acesso;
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
