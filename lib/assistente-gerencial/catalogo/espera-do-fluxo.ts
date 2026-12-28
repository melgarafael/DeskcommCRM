import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { HEADER_VERSAO_RASCUNHO } from "@/lib/visual/versao-do-rascunho";
import { montarRevisao } from "./plano";
import { acesso, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import type { pedidoDeEspera, AjusteDeEspera, PedidoDeRotina } from "./plano";

const localizar = "Abra o rascunho de follow-up ou informe o nome exato.";
const indisponivel = "Confira se o follow-up existe e está em rascunho, sem versão publicada.";
export async function lerFluxo(
  c: ContextoPlano,
  alvo: { id: string } | { nome: string | null; caminho: string },
) {
  await acesso(c, "followup_flows");
  const q = c.db
    .from("followup_flow_pointers")
    .select("id,name,updated_at,draft_graph")
    .eq("organization_id", c.org)
    .eq("surface", "followup")
    .eq("status", "draft")
    .is("active_version_id", null);
  const id =
    "id" in alvo
      ? alvo.id
      : !alvo.nome && /^\/app\/ai\/followups\/([^/]+)\/?$/.exec(alvo.caminho)?.[1];
  let consulta;
  if (id && z.uuid().safeParse(id).success) consulta = q.eq("id", id);
  else if ("nome" in alvo && alvo.nome) consulta = q.eq("name", alvo.nome);
  else throw new Impedimento(localizar);
  const { data } = await consulta.limit(2).throwOnError();
  if (data.length !== 1) throw new Impedimento(indisponivel);
  const f = data[0]!;
  const grafo = flowGraphSchema.safeParse(f.draft_graph);
  if (!grafo.success) throw new Impedimento("Abra o desenho no editor para revisar as etapas.");
  return {
    id: f.id,
    nome: f.name,
    versao: f.updated_at,
    grafo: grafo.data,
    original: f.draft_graph,
  };
}

// O schema executável aplica defaults. Edite a representação original que já passou por ele.
const desenhoOriginal = z.looseObject({
  nodes: z.array(
    z.looseObject({
      id: z.string(),
      type: z.string(),
      label: z.string(),
      config: z.record(z.string(), z.unknown()),
    }),
  ),
});
export function alterarEspera(original: unknown, id: string, minutos: number) {
  const grafo = desenhoOriginal.parse(original);
  return {
    ...grafo,
    nodes: grafo.nodes.map((n) => {
      if (n.id !== id || n.type !== "wait" || n.config.mode !== "fixed") return n;
      const anterior = Number(n.config.duration_ms) / 60000 + " min";
      return {
        ...n,
        label: n.label === anterior ? minutos + " min" : n.label,
        config: { ...n.config, duration_ms: minutos * 60000 },
      };
    }),
  };
}

async function prepararPassoDeEspera(
  c: ContextoPlano,
  caminho: string,
  pedido: z.infer<typeof pedidoDeEspera>,
) {
  const f = await lerFluxo(c, { nome: pedido.nome, caminho });
  const esperas = f.grafo.nodes.filter(
    (n) =>
      n.type === "wait" &&
      n.config.mode === "fixed" &&
      (pedido.rotulo === null || n.label === pedido.rotulo) &&
      (pedido.minutos_atuais === null || n.config.duration_ms === pedido.minutos_atuais * 60000),
  );
  const n = esperas[0];
  if (esperas.length !== 1 || n?.type !== "wait" || n.config.mode !== "fixed")
    throw new Impedimento(
      "Qual espera fixa você quer alterar? Confira o nome da etapa e a duração atual.",
    );
  const antes = n.config.duration_ms / 60000;
  if (antes === pedido.novos_minutos) throw new Impedimento("Esta espera já tem a duração pedida.");
  const p: AjusteDeEspera = {
    tipo: "espera",
    id: f.id,
    nome: f.nome,
    versao: f.versao,
    no: n.id,
    rotulo: n.label,
    antes,
    depois: pedido.novos_minutos,
    hash: hashDoCorpo(alterarEspera(f.original, n.id, pedido.novos_minutos)),
  };
  return p;
}

export async function prepararFluxoExistente(
  c: ContextoPlano,
  existente: NonNullable<PedidoDeRotina["fluxos_existentes"]>[number],
) {
  if (existente.ajuste)
    return prepararPassoDeEspera(c, "", { ...existente.ajuste, nome: existente.nome });
  const f = await lerFluxo(c, { nome: existente.nome, caminho: "" });
  return { tipo: "usar_fluxo" as const, id: f.id, nome: f.nome, versao: f.versao };
}

export async function proporEspera(
  c: ContextoPlano,
  caminho: string,
  pedido: z.infer<typeof pedidoDeEspera>,
) {
  const p = await prepararPassoDeEspera(c, caminho, pedido);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [p],
    conferidos: [],
    publico: null,
  });
}

export async function gravarEspera(
  c: ContextoPlano,
  p: AjusteDeEspera,
  origem: string,
  antes: () => Promise<void>,
) {
  const f = await lerFluxo(c, { id: p.id });
  const grafo = alterarEspera(f.original, p.no, p.depois);
  if (f.nome !== p.nome || f.versao !== p.versao || hashDoCorpo(grafo) !== p.hash)
    throw new Impedimento(mudou);
  const { PATCH } = await import("@/app/api/v1/ai/followup-flows/[id]/route");
  await antes();
  const req = new NextRequest(new URL("/api/v1/ai/followup-flows/" + p.id, origem), {
    method: "PATCH",
    headers: { [HEADER_VERSAO_RASCUNHO]: p.versao, "Content-Type": "application/json" },
    body: JSON.stringify({ draft_graph: grafo }),
  });
  const resposta = await PATCH(req, {
    params: Promise.resolve({ id: p.id }),
    revisao: { empresa: c.org, usuario: c.usuario },
  });
  if (!resposta.ok)
    throw new Impedimento(
      resposta.status === 409 ? mudou : "Confira o rascunho antes de repetir a operação.",
    );
}

export async function conferirEspera(c: ContextoPlano, p: AjusteDeEspera) {
  const f = await lerFluxo(c, { id: p.id });
  if (f.nome !== p.nome || hashDoCorpo(f.original) !== p.hash) throw new Impedimento(mudou);
  return { id: f.id, versao: f.versao };
}
