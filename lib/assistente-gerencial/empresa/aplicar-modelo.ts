import "server-only";
import { randomUUID } from "node:crypto";
import {
  lePlanosDoSettings,
  aplicarPlanoDeTarefas,
  type PlanoDeTarefas,
} from "@/lib/tarefas/plano";
import { portaDoCliente } from "@/lib/tarefas/criar-tarefa";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { portaDaAplicacao, type Db } from "@/lib/db";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { assinarPlano } from "../assinatura-do-plano";
import {
  acesso,
  Impedimento,
  mudou,
  semDisparo,
  unico,
  type ContextoPlano,
} from "../catalogo/preparar-plano";
import { localizarNegocio } from "../catalogo/rotina-do-negocio";
import { membrosDaEquipe } from "../catalogo/fila-do-operador";
import { lerModelos, chaveDoModelo } from "./modelos";
import { pedidoDeAplicacao, type PedidoDeAplicacao, type Aplicacao } from "./aplicar-modelo-schema";

const recusa =
  "Já existem tarefas ou uma aplicação desse modelo no negócio. Confira a lista antes de prosseguir.";
function exigir(ok: unknown): asserts ok {
  if (!ok) throw new Impedimento(mudou);
}
export function tarefasParaRevisao(m: PlanoDeTarefas) {
  return m.passos.map((s) => {
    if (
      s.prazo.modo !== "dias_a_partir_de_hoje" ||
      s.atribuir_a !== "dono_do_lead" ||
      s.titulo.includes("{{")
    )
      throw new Impedimento(
        "Escolha um modelo com títulos fixos, prazos em dias e atribuição ao vendedor do negócio.",
      );
    return {
      titulo: s.titulo,
      descricao: s.descricao,
      prioridade: s.prioridade,
      vence_em_dias: s.prazo.dias,
    };
  });
}
async function conferirAcesso(c: ContextoPlano) {
  await acesso(c, "crm_tasks");
  await semDisparo(c, ["task.created", "crm_task.created"]);
  const { bruto, estado } = await lerModelos(c);
  const equipe = await membrosDaEquipe(c);
  return { lista: lePlanosDoSettings({ task_plans: bruto }), estado, equipe };
}
type Alvo = Pick<Aplicacao, "negocio" | "modelo">;
async function livre(db: Db, org: string, p: Alvo) {
  const anterior = await db.queryOne(
    `select 1 where exists (select 1 from crm_lead_activities
 where organization_id=$1 and lead_id=$2 and type='task_plan_applied' and payload->>'plano_id'=$3::text)
 or exists (select 1 from crm_tasks where organization_id=$1 and lead_id=$2 and plan_id=$3::text)`,
    [org, p.negocio, p.modelo],
  );
  if (anterior) throw new Impedimento(recusa);
}
export async function proporAplicacoes(c: ContextoPlano, pedido: PedidoDeAplicacao) {
  const { aplicacoes } = pedidoDeAplicacao.parse(pedido);
  const { lista, estado, equipe } = await conferirAcesso(c);
  const passos: Aplicacao[] = [];
  for (const a of aplicacoes) {
    const m = unico(
      lista.filter((m) => chaveDoModelo(m.nome) === chaveDoModelo(a.modelo)),
      "Informe o nome exato de um único modelo salvo.",
    );
    const x = await localizarNegocio(
      c,
      { negocio: a.negocio, pessoa: a.pessoa, regra: null },
      true,
    );
    const vendedor = equipe.find((e) => e.user_id === x.owner_user_id)?.full_name;
    if (!vendedor || !x.owner_user_id)
      throw new Impedimento(
        "Defina um vendedor ativo com nome no negócio antes de aplicar o modelo.",
      );
    if (passos.some((p) => p.modelo === m.id && p.negocio === x.id))
      throw new Impedimento("O mesmo modelo foi pedido duas vezes para o mesmo negócio.");
    await livre(portaDaAplicacao(), c.org, { negocio: x.id, modelo: m.id });
    passos.push({
      tipo: "aplicar_modelo",
      id: randomUUID(),
      instante: new Date().toISOString(),
      base: estado,
      modelo: m.id,
      nome: m.nome,
      negocio: x.id,
      titulo: x.title,
      contatoId: x.contact_id,
      pessoa: x.pessoa,
      dono: x.owner_user_id,
      vendedor,
      versao: x.updated_at,
      tarefas: tarefasParaRevisao(m),
    });
  }
  return assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos,
    vence: new Date(Date.now() + 900000).toISOString(),
  });
}
export async function revisarAplicacao(c: ContextoPlano, p: Aplicacao, incerto: boolean) {
  const { estado, equipe } = await conferirAcesso(c);
  const x = await localizarNegocio(c, { id: p.negocio }, true);
  exigir(
    x.contact_id === p.contatoId &&
      x.pessoa === p.pessoa &&
      x.owner_user_id === p.dono &&
      x.title === p.titulo &&
      equipe.some((e) => e.user_id === p.dono && e.full_name === p.vendedor),
  );
  if (!incerto) {
    exigir(estado === p.base && x.updated_at === p.versao);
    await livre(portaDaAplicacao(), c.org, p);
  }
}
type Linha = {
  id: string;
  title: string;
  description: string | null;
  due_date: Date | string;
  priority: string;
  assigned_to: string;
  contact_id: string;
  plan_step: number;
  status: string;
};
export function verificarTarefas(p: Aplicacao, ids: string[], linhas: Linha[], inicio?: number) {
  exigir(
    linhas.length === p.tarefas.length &&
      ids.length === linhas.length &&
      new Set(ids).size === ids.length,
  );
  const prazos = linhas.map((l) => new Date(l.due_date).getTime());
  const base = inicio ?? prazos[0]! - p.tarefas[0]!.vence_em_dias * 86400000;
  exigir(base >= new Date(p.instante).getTime());
  for (const [i, t] of p.tarefas.entries()) {
    const x = linhas[i]!;
    exigir(
      x.id === ids[i] &&
        x.plan_step === i + 1 &&
        x.title === t.titulo &&
        x.description === t.descricao &&
        x.priority === t.prioridade &&
        x.status === "pending" &&
        x.assigned_to === p.dono &&
        x.contact_id === p.contatoId &&
        prazos[i] === base + t.vence_em_dias * 86400000,
    );
  }
  return hashDoCorpo({ ids, prazos });
}
async function recibo(db: Db, org: string, p: Aplicacao, inicio?: number) {
  const args = [org, p.negocio, p.modelo];
  const marca = await db.queryOne<{ ids: string[]; operacao: string | null }>(
    `select payload->'tarefa_ids' as ids, payload->>'operacao_id' as operacao from crm_lead_activities
 where organization_id=$1 and lead_id=$2 and type='task_plan_applied' and payload->>'plano_id'=$3 limit 2`,
    args,
  );
  exigir(marca?.operacao === p.id && Array.isArray(marca.ids));
  const tarefas = await db.query<Linha>(
    `select id,title,description,due_date,priority,assigned_to,contact_id,plan_step,status from crm_tasks
 where organization_id=$1 and lead_id=$2 and plan_id=$3 order by plan_step`,
    args,
  );
  return verificarTarefas(p, marca.ids, tarefas, inicio);
}
export async function aplicar(c: ContextoPlano, p: Aplicacao, antes: () => Promise<void>) {
  await revisarAplicacao(c, p, false);
  await antes();
  const cn = await getRequestPool().connect();
  const efeitos: (() => Promise<void>)[] = [];
  let descartar = false;
  try {
    await cn.query("begin");
    await cn.query("set local lock_timeout='4s'");
    const db = portaDoCliente(cn);
    const org = await db.queryOne<{ task_plans: unknown }>(
      "select settings->'task_plans' as task_plans from organizations where id=$1 for share",
      [c.org],
    );
    exigir(hashDoCorpo(lePlanosDoSettings(org)) === p.base);
    exigir(
      await db.queryOne(
        `select n.id from crm_leads n join contacts f on f.organization_id=n.organization_id and f.id=n.contact_id
 where n.organization_id=$1 and n.id=$2 and n.owner_user_id=$3 and n.contact_id=$4 and n.updated_at=$5 and n.status='open' and n.title=$6
 and f.name=$7 and not f.is_personal and not f.is_anonymized and f.is_merged_into is null for update of n for share of f`,
        [c.org, p.negocio, p.dono, p.contatoId, p.versao, p.titulo, p.pessoa],
      ),
    );
    await livre(db, c.org, p);
    const agora = new Date();
    const res = await aplicarPlanoDeTarefas(db, {
      organizationId: c.org,
      leadId: p.negocio,
      planoId: p.modelo,
      operacaoId: p.id,
      origem: "assistente:" + p.id,
      requestId: c.requestId,
      agora,
      aposCommit: (fn) => efeitos.push(fn),
    });
    if (!res.ok)
      throw new Impedimento(
        "Não foi possível concluir o modelo. Confira o negócio antes de pedir outra revisão.",
      );
    exigir(!res.ja_aplicado && res.tarefa_ids.length === p.tarefas.length);
    await recibo(db, c.org, p, agora.getTime());
    await cn.query("commit");
  } catch (e) {
    try {
      await cn.query("rollback");
    } catch {
      descartar = true;
    }
    throw e;
  } finally {
    cn.release(descartar);
  }
  for (const efeito of efeitos) await efeito();
}
export async function conferirAplicacao(c: ContextoPlano, p: Aplicacao) {
  await revisarAplicacao(c, p, true);
  const estado = await recibo(portaDaAplicacao(), c.org, p);
  return { id: p.id, versao: p.instante, estado };
}
