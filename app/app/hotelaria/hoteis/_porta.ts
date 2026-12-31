import "server-only";

import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * A porta das telas de hotéis: gerente, e a hotelaria LIGADA nesta empresa
 * (módulo instalado + `settings.hotelaria.ativa`). Desligada, a tela não existe
 * (404) — a mesma resposta das rotas da API.
 */
export async function portaDosHoteis(): Promise<void> {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/403");
  if (!(await hotelariaLigada(createAdminClient(), org.orgId))) notFound();
}
