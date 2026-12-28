import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { definirMetaMensal } from "@/app/actions/settings/definirMetaMensal";
import { moedaDaOrganizacao } from "@/lib/metrics/moeda-da-organizacao";
import { lerMetasDoMes } from "@/lib/metrics/metas-do-mes";
import { janelaDoDesempenho } from "@/lib/metrics/periodo-do-desempenho";
import { catalogoDoOperador } from "./catalogo-do-operador";
import type { pedidoDeMeta, PassoDeMeta } from "./gestao-da-empresa-schema";
import { montarRevisao } from "./plano";
import { acesso, buscarFunilAtivo, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
type Pedido = z.infer<typeof pedidoDeMeta>;
const negado = "Sem permissão para esta operação.";

export async function consultarMetas(
  c: ContextoPlano,
  p: Pick<Pedido, "mes" | "destino">,
  fuso: string,
  visiveis: readonly string[],
) {
  await acesso(c, "metrics");
  if (p.destino.escopo === "funil" && !visiveis.includes("/app/kanban"))
    throw new Impedimento(negado);
  const funil = p.destino.escopo === "funil" ? await buscarFunilAtivo(c, p.destino.nome) : null;
  const de = p.mes + "-01";
  const fim = new Date(de + "T00:00:00Z");
  fim.setUTCMonth(fim.getUTCMonth() + 1, 0);
  const periodo = janelaDoDesempenho({ de, ate: fim.toISOString().slice(0, 10) }, fuso);
  if (!("janela" in periodo)) throw new Impedimento("Confira o mês e o fuso da empresa.");
  const r = await lerMetasDoMes({
    supabase: c.db,
    orgId: c.org,
    de: periodo.janela.from,
    ate: periodo.janela.to,
    periodo: de,
    agora: new Date(),
  });
  if (!r.ok) throw new Impedimento("Não consegui consultar as metas no Desempenho.");
  const metas = r.metas
    .filter((m) => m.vendedor_id === null && m.pipeline_id === (funil?.id ?? null))
    .map((m) => {
      const divisor = m.indicador === "valor_vendido" ? 100 : 1;
      return {
        indicador: m.indicador,
        moeda: m.moeda,
        alvo: m.alvo / divisor,
        ...(m.realizado_truncado
          ? { parcial: true, aviso: "Leitura incompleta. Confira o valor no Desempenho." }
          : {
              realizado: m.realizado / divisor,
              falta: m.falta / divisor,
              atingida: m.atingida,
              percentual: m.percentual,
            }),
      };
    });
  return {
    mes: p.mes,
    fuso,
    destino: p.destino,
    estado: metas.length ? "cadastrada" : "sem_meta",
    metas,
  };
}

async function ler(c: ContextoPlano, p: Pedido) {
  const op = (await catalogoDoOperador(c)).find((o) => o.id === "meta_mensal");
  if (!op || (p.destino.escopo === "funil" && !op.destinos?.includes("/app/kanban")))
    throw new Impedimento(negado);
  if (p.indicador === "valor_vendido") {
    if (!p.moeda || p.moeda !== (await moedaDaOrganizacao(c.org)))
      throw new Impedimento("Confira a moeda da empresa antes de definir a meta.");
  } else if (p.moeda || p.alvo > 1000000)
    throw new Impedimento("Informe uma quantidade válida de vendas ganhas.");
  const funil =
    p.destino.escopo === "funil" ? (await buscarFunilAtivo(c, p.destino.nome)).id : null;
  const q = c.db
    .from("crm_metas")
    .select("id,alvo,updated_at")
    .eq("organization_id", c.org)
    .eq("periodo", p.mes + "-01")
    .eq("indicador", p.indicador)
    .is("vendedor_id", null);
  const { data: anterior } = await (funil ? q.eq("pipeline_id", funil) : q.is("pipeline_id", null))
    .maybeSingle()
    .throwOnError();
  return { funil, anterior };
}

export async function proporMeta(c: ContextoPlano, p: Pedido) {
  const atual = await ler(c, p);
  if (atual.anterior?.alvo === p.alvo)
    throw new Impedimento("Essa meta já está configurada com o valor pedido.");
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [{ ...p, ...atual, tipo: "meta_mensal" }],
    conferidos: [],
  });
}
export async function revisarMeta(c: ContextoPlano, p: PassoDeMeta) {
  const atual = await ler(c, p);
  if (
    atual.funil !== p.funil ||
    atual.anterior?.id !== p.anterior?.id ||
    atual.anterior?.alvo !== p.anterior?.alvo ||
    atual.anterior?.updated_at !== p.anterior?.updated_at
  )
    throw new Impedimento(mudou);
}
export async function gravarMeta(c: ContextoPlano, p: PassoDeMeta, antes: () => Promise<void>) {
  await revisarMeta(c, p);
  await antes();
  const r = await definirMetaMensal({
    periodo: p.mes,
    indicador: p.indicador,
    pipeline_id: p.funil,
    alvo: p.alvo,
    revisao: { empresa: c.org, usuario: c.usuario, anterior: p.anterior },
  });
  if (!r.ok)
    throw new Impedimento(
      r.error === "validation_failed" ? mudou : "O CRM recusou a alteração da meta.",
    );
}
export async function conferirMeta(c: ContextoPlano, p: PassoDeMeta, id?: string) {
  const { funil, anterior: salva } = await ler(c, p);
  if (
    !salva ||
    funil !== p.funil ||
    salva.alvo !== p.alvo ||
    (id && id !== salva.id) ||
    (p.anterior && salva.id !== p.anterior.id)
  )
    throw new Impedimento(mudou);
  return { id: salva.id, versao: salva.updated_at };
}
