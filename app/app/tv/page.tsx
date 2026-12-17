import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { lerTelaTv } from "@/lib/tv/ler-tela-tv";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

import { TelaTv } from "./_components/TelaTv";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tela de TV" };

/**
 * TELA DE TV (fatia 1 da #6429) — em tela cheia, sem menu lateral, para ficar
 * aberta numa TV. Usa o mesmo layout de sessão de `/app` (`requireAuth` +
 * `resolveActiveOrg`), aceita «Somente leitura» e papeis de leitura da org, e
 * atualiza sozinha a cada 20 s. Só leitura: nenhuma ação de escrita nesta rota.
 *
 * Leitura e isolamento moram em `lib/tv/ler-tela-tv.ts` (organização vinda da
 * sessão, filtro explícito por `organization_id` em toda consulta).
 */
export default async function TelaTvPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const db = await createClient();
  const resultado = await lerTelaTv({
    db,
    orgId: activeOrg.orgId,
    role: activeOrg.role,
    fuso: activeOrg.timezone,
    moeda: activeOrg.currency,
    nomeDaOrganizacao: activeOrg.name,
    nomesDaEquipe: (ids) => nomesDosAtendentes(activeOrg.orgId, ids),
  });

  if (!resultado.ok) {
    if (resultado.motivo === "sem_permissao") redirect("/403");
    throw new Error(`tela-tv: leitura falhou${resultado.mensagem ? ` (${resultado.mensagem})` : ""}`);
  }

  return <TelaTv tela={resultado.tela} />;
}
