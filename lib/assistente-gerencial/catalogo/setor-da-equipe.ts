import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { z } from "zod";
import { PATCH } from "@/app/api/v1/attendants/sectors/[id]/route";
import { seSetoresDesligado } from "@/lib/atendimento/setores-modulo";
import { createAdminClient } from "@/lib/supabase/admin";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import type { pedidoDeSetor, PassoDeSetor } from "./gestao-da-empresa-schema";

export async function setoresDaEmpresa(
  c: ContextoPlano,
  alvo: { nome: string | null } | { id: string },
) {
  await acesso(c, "attendant_sectors");
  if (await seSetoresDesligado(c.requestId, c.org))
    throw new Impedimento("O módulo de setores está indisponível nesta empresa.");
  let q = c.db
    .from("attendant_sectors")
    .select("id,name,description,updated_at")
    .eq("organization_id", c.org);
  if ("id" in alvo) q = q.eq("id", alvo.id);
  else if (alvo.nome) q = q.ilike("name", termo(alvo.nome));
  return (await q.order("name").limit(21).throwOnError()).data;
}
export async function proporSetor(c: ContextoPlano, pedido: z.infer<typeof pedidoDeSetor>) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "editar_setor"))
    throw new Impedimento("Sem permissão para esta operação.");
  const s = unico(
    await setoresDaEmpresa(c, { nome: pedido.setor }),
    "Identifique um único setor pelo nome.",
  );
  if ((pedido.alteracao.campo === "nome" ? s.name : s.description) === pedido.alteracao.valor)
    throw new Impedimento("O setor já tem o valor pedido.");
  const p: PassoDeSetor = {
    tipo: "editar_setor",
    id: s.id,
    operacao: randomUUID(),
    versao: s.updated_at,
    nome: s.name,
    descricao: s.description,
    alteracao: pedido.alteracao,
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 15 * 60000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
export async function revisarSetor(c: ContextoPlano, p: PassoDeSetor) {
  const s = unico(await setoresDaEmpresa(c, { id: p.id }), mudou);
  if (s.updated_at !== p.versao || s.name !== p.nome || s.description !== p.descricao)
    throw new Impedimento(mudou);
}
export async function gravarSetor(c: ContextoPlano, p: PassoDeSetor, antes: () => Promise<void>) {
  await revisarSetor(c, p);
  await antes();
  const corpo =
    p.alteracao.campo === "nome" ? { name: p.alteracao.valor } : { description: p.alteracao.valor };
  const r = await PATCH(
    new NextRequest("http://localhost/api/v1/attendants/sectors/" + p.id, {
      method: "PATCH",
      body: JSON.stringify(corpo),
    }),
    {
      params: Promise.resolve({ id: p.id }),
      revisao: { empresa: c.org, usuario: c.usuario, versao: p.versao, operacao: p.operacao },
    },
  );
  if (!r.ok)
    throw new Impedimento(
      r.status === 409 || r.status === 404 ? mudou : "O CRM recusou a alteração do setor.",
    );
}
export async function conferirSetor(c: ContextoPlano, p: PassoDeSetor) {
  const s = unico(await setoresDaEmpresa(c, { id: p.id }), mudou);
  if ((p.alteracao.campo === "nome" ? s.name : s.description) !== p.alteracao.valor)
    throw new Impedimento(mudou);
  const { data } = await createAdminClient()
    .from("api_audit_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("resource_type", "attendant_sectors")
    .eq("resource_id", p.id)
    .eq("request_id", p.operacao)
    .eq("action", "attendant.sector_updated")
    .maybeSingle()
    .throwOnError();
  if (!data?.created_at) throw new Impedimento("Confira a alteração no histórico da equipe.");
  return { id: p.id, versao: data.created_at };
}
