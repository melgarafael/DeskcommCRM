import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { lerPainelDeConsultoria } from "@/lib/metrics/ler-painel-consultoria";
import { dataNoFuso, fusoDoRelatorio, janelaDoRelatorio } from "@/lib/relatorios/janela";
import { createClient } from "@/lib/supabase/server";
import { nomesDosAtendentes } from "@/lib/users/nome-do-atendente";

import { PainelDeConsultoria } from "../_components/PainelDeConsultoria";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Painel de consultoria" };

/**
 * PAINEL DE CONSULTORIA — um funil por vez, com prazos e o que agir primeiro.
 *
 * Endereço próprio para poder ser escolhido como TELA INICIAL (a opção de
 * interface `inicio` só aceita portas do catálogo). Pede o mesmo papel do
 * Desempenho; a RLS decide quais negócios aparecem. `?modo=tv` cobre a tela.
 */
export default async function PainelDeConsultoriaPage({
  searchParams,
}: {
  searchParams?: Promise<{ modo?: string | string[]; funil?: string | string[] }>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.agent) redirect("/403");

  const parametros = searchParams ? await searchParams : undefined;
  const primeiro = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

  const db = await createClient();
  const { data, error } = await db
    .from("crm_pipelines")
    .select("id, name, is_default")
    .eq("organization_id", activeOrg.orgId)
    .eq("is_archived", false)
    .order("position");
  if (error) throw new Error(`painel-consultoria: funis: ${error.message}`);
  const funis = (data ?? []) as Array<{ id: string; name: string; is_default: boolean }>;
  const pedido = primeiro(parametros?.funil);
  const funil = funis.find((f) => f.id === pedido) ?? funis.find((f) => f.is_default) ?? funis[0];
  if (!funil) redirect("/app/metrics");

  const agora = new Date();
  const fuso = fusoDoRelatorio(activeOrg.timezone);
  const hoje = dataNoFuso(agora, fuso);
  const dados = await lerPainelDeConsultoria(db, {
    organizationId: activeOrg.orgId,
    pipelineId: funil.id,
    requestId: randomUUID(),
    agora,
    inicioDoMes: janelaDoRelatorio(`${hoje.slice(0, 7)}-01`, hoje, fuso).from,
  });
  const ids = [...new Set(dados.painel.fila.flatMap((i) => i.responsavelId ?? []))];
  const nomes = ids.length ? await nomesDosAtendentes(activeOrg.orgId, ids) : new Map<string, string>();

  return (
    <PainelDeConsultoria
      dados={dados}
      funis={funis}
      funilId={funil.id}
      responsaveis={Object.fromEntries(
        [...nomes].flatMap(([id, nome]) => (nome ? [[id, nome]] : [])),
      )}
      idioma={user.idioma}
      tv={primeiro(parametros?.modo) === "tv"}
    />
  );
}
