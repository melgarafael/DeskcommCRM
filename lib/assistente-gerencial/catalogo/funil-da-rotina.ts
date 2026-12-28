import "server-only";
import {
  acesso,
  buscarFunilAtivo,
  termo,
  unico,
  type ContextoPlano,
} from "./preparar-plano";
import type { Rascunho, Rotina } from "./plano";

type Recorte = NonNullable<Extract<Rotina, { recurso: "automacao" }>["recorte"]>;
type Destino = NonNullable<Rascunho["destino"]>;

function etapas(c: ContextoPlano, id: string) {
  return c.db
    .from("crm_stages")
    .select("id,name,updated_at,agent_id")
    .eq("organization_id", c.org)
    .eq("pipeline_id", id)
    .eq("is_archived", false);
}

export async function consultarEtapas(c: ContextoPlano, funil: string) {
  await acesso(c, "pipeline_stages");
  const f = await buscarFunilAtivo(c, funil);
  const { data } = await etapas(c, f.id).order("position").order("id").limit(41).throwOnError();
  return {
    funil: f.name,
    etapas: data
      .slice(0, 40)
      .map((e) => ({ nome: e.name, tem_agente_vinculado: Boolean(e.agent_id) })),
    truncado: data.length > 40,
  };
}

export async function resolverRecorte(c: ContextoPlano, pedido: Recorte): Promise<Destino> {
  const f = await buscarFunilAtivo(c, pedido.funil);
  const funil = { id: f.id, nome: f.name, versao: f.updated_at };
  if (!pedido.etapa) return { funil, etapa: null };
  await acesso(c, "pipeline_stages");
  const { data } = await etapas(c, f.id).ilike("name", termo(pedido.etapa)).limit(2).throwOnError();
  const e = unico(data, "Qual é o nome exato da etapa nesse funil?");
  return { funil, etapa: { id: e.id, nome: e.name, versao: e.updated_at } };
}
