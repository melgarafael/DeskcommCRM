import "server-only";
import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import { estadoAgente, revisarRecurso } from "./reler-implantacao";
import { desenharFluxo, montarRegra } from "./desenho-da-implantacao";
import type { PassoEmpresa } from "./implantacao-schema";

async function acrescentarVinculos(c: ContextoPlano, p: PassoEmpresa, antes: () => Promise<void>) {
  const atual = await estadoAgente(c, p);
  const a = atual.alteracao;
  if (!a || !atual.vincular || atual.estado !== p.anterior) throw new Impedimento(mudou);
  await antes();
  // A edição da tela salva a versão inteira. Aqui só acrescentamos os vínculos revisados ao mesmo rascunho.
  const { rowCount } = await getRequestPool().query(
    `update ai_agent_versions v set pipeline_ids=$5,knowledge_source_ids=$6,followup=$7
 where v.organization_id=$1 and v.agent_id=$2 and v.id=$3 and v.xmin::text=$4 and v.status='draft'
 and exists (select 1 from ai_agents a where a.id=v.agent_id and a.organization_id=v.organization_id
 and a.archived_at is null and a.published_version_id is distinct from v.id)
 and not exists(select 1 from ai_agent_versions n where n.organization_id=$1 and n.agent_id=$2 and n.version_number>v.version_number and n.status in ('draft','published'))
 and (select count(*) from crm_pipelines where organization_id=$1 and id=any($5::uuid[]) and not is_archived)=cardinality($5::uuid[])
 and (select count(*) from ai_knowledge_sources where organization_id=$1 and id=any($6::uuid[]) and is_active)=cardinality($6::uuid[])
 and ($8::uuid is null or exists(select 1 from followup_flow_pointers where organization_id=$1 and id=$8 and surface='followup' and status='draft' and active_version_id is null))`,
    [c.org, p.id, a.id, a.revisao, a.funis, a.fontes, a.fluxo, p.fluxo_id],
  );
  if (rowCount !== 1) throw new Impedimento(mudou);
  await audit({
    action: "ai_agent.version_updated",
    organizationId: c.org,
    actorUserId: c.usuario,
    resourceType: "ai_agent_version",
    resourceId: a.id,
    requestId: c.requestId,
    metadata: { agent_id: p.id },
  });
}
export async function salvarRecurso(
  c: ContextoPlano,
  p: PassoEmpresa,
  origem: string,
  antes: () => Promise<void>,
) {
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await revisarRecurso(c, p, false);
  if (p.modo === "usar") return;
  if (p.modo === "vincular") return acrescentarVinculos(c, p, antes);
  const r = p.conteudo;
  const req = (rota: string, body: unknown) =>
    new NextRequest(new URL("/api/v1/" + rota, origem), {
      method: "POST",
      body: JSON.stringify(body),
    });
  const params = Promise.resolve({});
  const revisao = { empresa: c.org, usuario: c.usuario, id: p.id };
  let res: Response;
  switch (r.recurso) {
    case "funil": {
      const { POST } = await import("@/app/api/v1/pipelines/route");
      await antes();
      res = await POST(req("pipelines", { name: r.nome }), {
        params,
        revisao: { ...revisao, etapas: p.etapas },
      });
      break;
    }
    case "material": {
      const { POST } = await import("@/app/api/v1/ai/knowledge/sources/route");
      await antes();
      res = await POST(
        req("ai/knowledge/sources", {
          name: r.nome,
          source_type: "faq",
          items: r.itens?.map((i) => ({ question: i.pergunta, answer: i.resposta })),
        }),
        { params, revisao: { ...revisao, operacao: randomUUID() } },
      );
      break;
    }
    case "agente": {
      const { POST } = await import("@/app/api/v1/ai/agents/route");
      await antes();
      res = await POST(req("ai/agents", { name: r.nome, system_prompt: r.instrucoes }), {
        params,
        revisao: {
          ...revisao,
          fluxo: p.fluxo_id,
          funil: p.destino?.funil.id,
          materiais: p.materiais,
          ferramentas: r.ferramentas,
        },
      });
      break;
    }
    case "fluxo": {
      const { POST } = await import("@/app/api/v1/ai/followup-flows/route");
      await antes();
      res = await POST(req("ai/followup-flows", { name: r.nome }), {
        params,
        revisao: { ...revisao, grafo: desenharFluxo(r) },
      });
      break;
    }
    case "automacao": {
      const { POST } = await import("@/app/api/v1/automation-rules/route");
      await antes();
      res = await POST(req("automation-rules", montarRegra(r, p.fluxo_id, p.destino)), {
        params,
        revisao,
      });
      break;
    }
  }
  if (!res.ok)
    throw new Impedimento(
      r.recurso === "agente" && res.status === 422
        ? "O CRM recusou o rascunho. Confira as instruções e a configuração em IA › Provedores."
        : "O CRM recusou este passo. Revise os campos e as permissões pela tela.",
    );
}
