import "server-only";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

/** Toda tela do módulo passa por aqui: gerente para cima, e 404 onde a empresa não ligou. */
export async function portaDosTrabalhadores(): Promise<void> {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/403");
  if (!(await capacidadesDaOrganizacao(createAdminClient(), org.orgId)).includes("trabalhadores")) notFound();
}

/** O `[id]` do endereço: o que não é uuid não existe, e a API nem é consultada. */
export async function idDoEndereco(params: Promise<{ id: string }>): Promise<string> {
  const lido = z.uuid().safeParse((await params).id);
  if (!lido.success) notFound();
  return lido.data;
}
