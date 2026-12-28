import "server-only";
import type { PoolClient } from "pg";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import {
  writeRouterMembers,
  lockRouter,
  type RouterMemberInput,
} from "@/lib/ai/agents/router-members";
import { NEW_ROUTER_CONTEXT_MESSAGES } from "@/lib/ai/classifier-context";
import { audit } from "@/lib/audit";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import type { PassoIA } from "./configuracao-de-ia-schema";

type Banco = Pick<PoolClient, "query">;
export async function lerRoteador(db: Banco, org: string, id: string) {
  const {
    rows: [linha],
  } = await db.query<{
    name: string;
    is_active: boolean;
    channel_session_id: string;
    updated_at: string;
    created_at: string;
  }>(
    "select name,is_active,channel_session_id,updated_at::text,created_at::text from ai_routers where organization_id=$1 and id=$2",
    [org, id],
  );
  if (!linha) return null;
  const { rows: membros } = await db.query<RouterMemberInput>(
    "select agent_id,intent_name,intent_description,examples,flow_pointer_id,pipeline_id,stage_id from ai_router_members where organization_id=$1 and router_id=$2 order by position,id",
    [org, id],
  );
  return { ...linha, membros };
}
export function faltantes(p: PassoIA, atual: Awaited<ReturnType<typeof lerRoteador>>) {
  if (p.pedido.tipo !== "roteador") throw new Impedimento(mudou);
  if (atual && (atual.name !== p.pedido.nome || atual.channel_session_id !== p.canal))
    throw new Impedimento(mudou);
  const novos: RouterMemberInput[] = [];
  for (const item of p.pedido.intencoes) {
    const agente = p.agentes.find((a) => a.nome === item.agente);
    if (!agente) throw new Impedimento(mudou);
    const membros =
      atual?.membros.filter((m) => m.agent_id === agente.id || m.intent_name === item.nome) ?? [];
    if (!membros.length)
      novos.push({
        agent_id: agente.id,
        intent_name: item.nome,
        intent_description: item.descricao,
        examples: item.exemplos,
      });
    else if (
      membros.length !== 1 ||
      membros[0]!.agent_id !== agente.id ||
      membros[0]!.intent_name !== item.nome ||
      membros[0]!.intent_description !== item.descricao ||
      hashDoCorpo(membros[0]!.examples) !== hashDoCorpo(item.exemplos)
    )
      throw new Impedimento(
        "Já existe uma intenção diferente para esse nome ou agente. Confira o roteador.",
      );
  }
  if (novos.length && atual?.is_active)
    throw new Impedimento("Pause e revise o roteador antes de alterar os destinos.");
  return novos;
}

export async function lerVersao(db: Banco, org: string, id: string) {
  const {
    rows: [v],
  } = await db.query<{
    id: string;
    revisao: string;
    criada: string;
    versao: number;
    fontes: string[];
  }>(
    `select v.id,v.xmin::text as revisao,v.created_at::text as criada,v.version_number as versao,v.knowledge_source_ids as fontes
      from ai_agent_versions v join ai_agents a on a.id=v.agent_id and a.organization_id=v.organization_id
      where v.organization_id=$1 and a.id=$2 and a.archived_at is null and v.status='draft'
      and a.published_version_id is distinct from v.id and not exists
      (select 1 from ai_agent_versions n where n.organization_id=v.organization_id and n.agent_id=v.agent_id
       and n.version_number>v.version_number and (n.status='draft' or n.id=a.published_version_id))
      order by v.version_number desc limit 1`,
    [org, id],
  );
  return v ?? null;
}
export function estadoRoteador(r: Awaited<ReturnType<typeof lerRoteador>>) {
  return r ? hashDoCorpo(r) : null;
}
export function estadoVersao(v: Awaited<ReturnType<typeof lerVersao>>) {
  return v ? hashDoCorpo([v.id, v.revisao, v.fontes]) : null;
}
export async function salvarVinculos(c: ContextoPlano, p: PassoIA, antes: () => Promise<void>) {
  const db = await getRequestPool().connect();
  let erro: Error | undefined;
  let versaoId: string | undefined;
  let criado = false;
  try {
    await db.query("begin");
    for (const a of p.agentes) {
      const { rowCount } = await db.query(
        "select id from ai_agents where organization_id=$1 and id=$2 and lower(name)=lower($3) and archived_at is null for share",
        [c.org, a.id, a.nome],
      );
      if (rowCount !== 1) throw new Impedimento(mudou);
    }
    if (p.pedido.tipo === "roteador") {
      const { rowCount } = await db.query(
        "select id from channel_sessions where organization_id=$1 and id=$2 and lower(display_name)=lower($3) and archived_at is null for share",
        [c.org, p.canal, p.pedido.canal],
      );
      if (rowCount !== 1) throw new Impedimento(mudou);
      if (p.estadoAnterior) await lockRouter(db, c.org, p.id);
      const atual = await lerRoteador(db, c.org, p.id);
      if (estadoRoteador(atual) !== p.estadoAnterior) throw new Impedimento(mudou);
      const novos = faltantes(p, atual);
      await antes();
      if (!atual) {
        await db.query(
          `insert into ai_routers(id,organization_id,name,channel_session_id,is_active,config,created_by)
         values($1,$2,$3,$4,false,$5,$6)`,
          [
            p.id,
            c.org,
            p.pedido.nome,
            p.canal,
            { context_message_count: NEW_ROUTER_CONTEXT_MESSAGES },
            c.usuario,
          ],
        );
        criado = true;
      }
      await writeRouterMembers(db, c.org, p.id, novos, "append");
    } else if (p.pedido.tipo === "acervo") {
      for (const m of p.materiais) {
        const { rowCount } = await db.query(
          "select id from ai_knowledge_sources where organization_id=$1 and id=$2 and lower(name)=lower($3) and is_active for share",
          [c.org, m.id, m.nome],
        );
        if (rowCount !== 1) throw new Impedimento(mudou);
      }
      const v = await lerVersao(db, c.org, p.id);
      if (
        !v ||
        (p.estadoAnterior
          ? estadoVersao(v) !== p.estadoAnterior
          : !p.agentes[0]?.previsto || v.versao !== 1 || v.fontes.length !== 0)
      )
        throw new Impedimento(mudou);
      await antes();
      const novos = [...new Set([...v.fontes, ...p.materiais.map((m) => m.id)])];
      const { rowCount } = await db.query(
        "update ai_agent_versions set knowledge_source_ids=$1 where organization_id=$2 and agent_id=$3 and id=$4 and status='draft' and xmin::text=$5",
        [novos, c.org, p.id, v.id, v.revisao],
      );
      if (rowCount !== 1) throw new Impedimento(mudou);
      versaoId = v.id;
    } else throw new Impedimento(mudou);
    await db.query("commit");
  } catch (e) {
    erro = e instanceof Error ? e : new Error("Falha na transação");
    await db.query("rollback");
    throw e;
  } finally {
    db.release(erro);
  }
  if (criado)
    await audit({
      action: "ai.router_created",
      organizationId: c.org,
      actorUserId: c.usuario,
      resourceType: "ai_router",
      resourceId: p.id,
      requestId: p.operacao,
      metadata: { channel_session_id: p.canal },
    });
  await audit({
    action: versaoId ? "ai_agent.version_updated" : "ai.router_members_updated",
    organizationId: c.org,
    actorUserId: c.usuario,
    resourceType: versaoId ? "ai_agent_version" : "ai_router",
    resourceId: versaoId ?? p.id,
    requestId: p.operacao,
    metadata: versaoId ? { fields: ["knowledge_source_ids"] } : { count: p.agentes.length },
  });
}
