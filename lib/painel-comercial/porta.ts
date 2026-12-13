/**
 * A PORTA DO PAINEL COMERCIAL — a mesma pergunta para a tela e para as rotas.
 *
 *  1. Capacidade `painel_comercial` desligada na organização → 404, como a
 *     tela de Propostas (`app/app/proposals/layout.tsx`): para quem não ligou,
 *     a rota não existe.
 *  2. Papel abaixo do mínimo configurado (`papel_minimo`, padrão `manager`) →
 *     403. A configuração das filas é sempre `manager`+.
 *
 * A organização é a da SESSÃO (`requireRole`/`resolveActiveOrg`), nunca do
 * pedido.
 */
import type { NextResponse } from "next/server";

import type { ApiError } from "@/lib/api/wrappers";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import { ROLE_RANK, type Role } from "@/lib/auth/types";
import { portaDaAplicacao } from "@/lib/db";
import { traduzir } from "@/lib/i18n/dicionario";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

import type { ConfigDoPainel } from "./config";
import { lerConfigDoPainel } from "./config-servidor";

/** Papel mínimo para CONFIGURAR (filas, membros, zerar ciclo). */
export const PAPEL_DA_CONFIGURACAO: Role = "manager";

export function alcancaPapel(papel: Role | string, minimo: Role): boolean {
  const rank = ROLE_RANK[papel as Role];
  return rank !== undefined && rank >= ROLE_RANK[minimo];
}

export async function painelLigado(organizationId: string): Promise<boolean> {
  const ligadas = await capacidadesDaOrganizacao(createAdminClient(), organizationId);
  return ligadas.includes("painel_comercial");
}

type Porta =
  | { ok: true; user: AuthUser; org: ActiveOrg; config: ConfigDoPainel; t: (texto: string) => string }
  | { ok: false; response: NextResponse<ApiError> };

export async function portaDaRota(
  requestId: string,
  opcoes: { configurar?: boolean } = {},
): Promise<Porta> {
  const authz = await requireRole("agent", { requestId, resource: "painel_comercial" });
  if (!authz.ok) return authz;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if (!(await painelLigado(authz.org.orgId))) {
    return { ok: false, response: fail("not_found", "Not found.", 404, { requestId }) };
  }
  const config = await lerConfigDoPainel(portaDaAplicacao(), authz.org.orgId);
  const minimo = opcoes.configurar ? PAPEL_DA_CONFIGURACAO : config.papel_minimo;
  if (!alcancaPapel(authz.org.role, minimo)) {
    return { ok: false, response: fail("forbidden", t("Seu papel não tem acesso ao painel comercial."), 403, { requestId }) };
  }
  return { ok: true, user: authz.user, org: authz.org, config, t };
}
