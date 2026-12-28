import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { z } from "zod";
import { POST as alterar } from "@/app/api/v1/prospecting/route";
import { createAdminClient } from "@/lib/supabase/admin";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { montarRevisao } from "./plano";
import type { selecionarProspeccao, PassoProspeccao } from "./cadastro-comercial-schema";
import { Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import { requireRole } from "@/lib/auth/require-role";
async function banco(c: ContextoPlano) {
  const auth = await requireRole("admin", { resource: "prospecting", requestId: c.requestId });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  return createAdminClient();
}
async function alvo(c: ContextoPlano, listaId: string, empresa: string) {
  const db = await banco(c);
  const { data } = await db
    .from("prospecting_candidates")
    .select("id,selected,status,updated_at")
    .eq("organization_id", c.org)
    .eq("campaign_id", listaId)
    .ilike("data->>name", termo(empresa))
    .limit(2)
    .throwOnError();
  return unico(data, "Identifique uma única empresa da lista de prospecção.");
}
export async function proporSelecao(c: ContextoPlano, q: z.infer<typeof selecionarProspeccao>) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "selecao_prospeccao"))
    throw new Impedimento("Sem permissão para esta operação.");
  const db = await banco(c);
  const { data } = await db
    .from("prospecting_campaigns")
    .select("id,name,status")
    .eq("organization_id", c.org)
    .ilike("name", termo(q.lista))
    .limit(2)
    .throwOnError();
  const lista = unico(data, "Identifique uma única lista de prospecção.");
  if (lista.status !== "draft")
    throw new Impedimento("A lista de prospecção precisa estar em rascunho.");
  const passos: PassoProspeccao[] = [];
  for (const empresa of new Set(q.empresas)) {
    const x = await alvo(c, lista.id, empresa);
    if (x.status !== "new") throw new Impedimento(mudou);
    if (x.selected !== q.selecionar && !passos.some((p) => p.id === x.id))
      passos.push({
        tipo: "selecao_prospeccao",
        id: x.id,
        operacao: randomUUID(),
        listaId: lista.id,
        lista: lista.name,
        empresa,
        versao: x.updated_at,
        selecionar: q.selecionar,
      });
  }
  if (!passos.length) throw new Impedimento("A seleção da lista já corresponde ao pedido.");
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    via_catalogo: true,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos,
    conferidos: [],
  });
}
export async function revisarSelecao(c: ContextoPlano, p: PassoProspeccao) {
  const x = await alvo(c, p.listaId, p.empresa);
  if (
    x.id !== p.id ||
    x.status !== "new" ||
    x.selected === p.selecionar ||
    x.updated_at !== p.versao
  )
    throw new Impedimento(mudou);
}
export async function gravarSelecao(
  c: ContextoPlano,
  p: PassoProspeccao,
  antes: () => Promise<void>,
) {
  await revisarSelecao(c, p);
  await antes();
  const req = new NextRequest("http://localhost/api/v1/prospecting", {
    method: "POST",
    body: JSON.stringify({
      action: "select",
      id: p.listaId,
      candidate_ids: [p.id],
      selected: p.selecionar,
    }),
  });
  const res = await alterar(req, {
    params: Promise.resolve({}),
    revisao: {
      id: p.operacao,
      empresa: c.org,
      usuario: c.usuario,
      versao: p.versao,
      lista: p.lista,
    },
  });
  if (!res.ok) throw new Impedimento(mudou);
}
export async function conferirSelecao(c: ContextoPlano, p: PassoProspeccao) {
  const x = await alvo(c, p.listaId, p.empresa);
  if (x.id !== p.id || x.selected !== p.selecionar) throw new Impedimento(mudou);
  const db = await banco(c);
  const { data } = await db
    .from("api_audit_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("action", "prospecting.changed")
    .eq("resource_type", "prospecting")
    .eq("resource_id", p.listaId)
    .eq("request_id", p.operacao)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  return { id: x.id, versao: data.created_at };
}
