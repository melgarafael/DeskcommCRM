import "server-only";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { chaveDeNome } from "@/lib/leads/stage-editing";
import { Impedimento, mudou, termo, type ContextoPlano } from "./preparar-plano";
import { permitir, validarFerramentasDoRascunho } from "./implantacao";
import type { Recurso, PassoEmpresa } from "./implantacao-schema";
import { desenharFluxo, montarRegra } from "./desenho-da-implantacao";

const tabelas = {
  funil: "crm_pipelines",
  material: "ai_knowledge_sources",
  agente: "ai_agents",
  fluxo: "followup_flow_pointers",
  automacao: "automation_rules",
} as const;
const conflito =
  "Já existe um recurso com esse nome e outra configuração. Revise o existente ou escolha outro nome.";
function exigir(ok: unknown, msg = conflito): asserts ok {
  if (!ok) throw new Impedimento(msg);
}
export async function localizar(c: ContextoPlano, r: Recurso) {
  await permitir(c, r.recurso);
  const { data } = await c.db
    .from(tabelas[r.recurso])
    .select("id")
    .eq("organization_id", c.org)
    .ilike("name", termo(r.nome))
    .limit(2)
    .throwOnError();
  exigir(data.length < 2, "Há registros com o mesmo nome. Identifique um único destino.");
  return data[0]?.id ?? null;
}

type Versao = {
  id: string;
  revisao: string;
  funis: string[];
  fontes: string[];
  fluxo: { enabled: boolean; flow_pointer_ids: string[] };
  ferramentas: string[];
  mesma: boolean;
  canal: string | null;
};
export async function estadoAgente(c: ContextoPlano, p: PassoEmpresa) {
  const r = p.conteudo;
  exigir(r.recurso === "agente");
  await permitir(c, "agente");
  const { data: a } = await c.db
    .from("ai_agents")
    .select("id,name,kind,is_default,paused_at,published_version_id,updated_at")
    .eq("organization_id", c.org)
    .eq("id", p.id)
    .is("archived_at", null)
    .maybeSingle()
    .throwOnError();
  exigir(a && a.kind === "mcp_agent");
  // Não carregar o texto das instruções existentes na conversa.
  const {
    rows: [v],
  } = await getRequestPool().query<Versao>(
    `select id,xmin::text as revisao, pipeline_ids as funis, knowledge_source_ids as fontes, followup as fluxo,
 tool_ids as ferramentas, channel_session_id as canal, ($3::text is null or system_prompt=$3) as mesma
 from ai_agent_versions where organization_id=$1 and agent_id=$2 and status='draft'
 and id is distinct from $4::uuid and version_number>coalesce((select version_number from ai_agent_versions
 where organization_id=$1 and agent_id=$2 and id=$4),0)
 order by version_number desc limit 1`,
    [c.org, p.id, r.instrucoes, a.published_version_id],
  );
  if (!v) {
    exigir(
      p.modo === "usar" &&
        a.published_version_id &&
        !p.destino &&
        !p.materiais.length &&
        !p.fluxo_id &&
        !r.instrucoes &&
        !r.ferramentas?.length,
    );
    return { estado: hashDoCorpo(a), versao: a.updated_at, vincular: false };
  }
  exigir(
    v.mesma &&
      (!r.ferramentas?.length || hashDoCorpo(v.ferramentas) === hashDoCorpo(r.ferramentas)),
  );
  const funis = [...new Set([...(v.funis ?? []), ...(p.destino ? [p.destino.funil.id] : [])])];
  const fontes = [...new Set([...(v.fontes ?? []), ...p.materiais])];
  const fluxos = [
    ...new Set([...(v.fluxo.flow_pointer_ids ?? []), ...(p.fluxo_id ? [p.fluxo_id] : [])]),
  ];
  const novoFluxo = fluxos.length !== (v.fluxo.flow_pointer_ids?.length ?? 0);
  const vincular =
    novoFluxo ||
    fontes.length !== (v.fontes?.length ?? 0) ||
    funis.length !== (v.funis?.length ?? 0);
  exigir(!novoFluxo || (!v.fluxo.enabled && fluxos.length <= 20));
  if (p.modo === "criar") {
    exigir(
      a.paused_at &&
        !a.published_version_id &&
        !a.is_default &&
        !v.canal &&
        !v.fluxo.enabled &&
        !vincular,
    );
    exigir(
      hashDoCorpo(v.ferramentas ?? []) === hashDoCorpo(r.ferramentas ?? []) &&
        funis.length === Number(!!p.destino) &&
        fontes.length === p.materiais.length &&
        fluxos.length === Number(!!p.fluxo_id),
    );
  }
  return {
    estado: hashDoCorpo([a, v.id, v.revisao]),
    versao: a.updated_at,
    vincular,
    alteracao: {
      id: v.id,
      revisao: v.revisao,
      funis,
      fontes,
      fluxo: novoFluxo ? { ...v.fluxo, flow_pointer_ids: fluxos } : v.fluxo,
    },
  };
}
type Estado = {
  estado: string;
  versao: string;
  vincular?: boolean;
  etapas?: PassoEmpresa["etapas"];
};
export async function estadoDoRecurso(c: ContextoPlano, p: PassoEmpresa): Promise<Estado> {
  const r = p.conteudo;
  await permitir(c, r.recurso);
  if (r.recurso === "agente") return estadoAgente(c, p);
  if (r.recurso === "funil") {
    const { data: f } = await c.db
      .from("crm_pipelines")
      .select("updated_at,name")
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .eq("is_archived", false)
      .maybeSingle()
      .throwOnError();
    exigir(f);
    const { data: etapas } = await c.db
      .from("crm_stages")
      .select("id,name,slug,is_won,is_lost")
      .eq("organization_id", c.org)
      .eq("pipeline_id", p.id)
      .eq("is_archived", false)
      .order("position")
      .order("id")
      .throwOnError();
    exigir(etapas.length);
    if (r.etapas_abertas)
      exigir(
        hashDoCorpo(
          etapas.filter((e) => !e.is_won && !e.is_lost).map((e) => chaveDeNome(e.name)),
        ) === hashDoCorpo(r.etapas_abertas.map(chaveDeNome)),
      );
    if (p.etapas.length) exigir(hashDoCorpo(p.etapas) === hashDoCorpo(etapas));
    return { estado: hashDoCorpo([f, etapas]), versao: f.updated_at, etapas };
  }
  if (r.recurso === "material") {
    const { data: m } = await c.db
      .from("ai_knowledge_sources")
      .select("created_at,name,source_type")
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .eq("is_active", true)
      .maybeSingle()
      .throwOnError();
    exigir(m);
    const { data: itens } = await c.db
      .from("ai_faq_items")
      .select("question,answer")
      .eq("organization_id", c.org)
      .eq("knowledge_source_id", p.id)
      .order("position")
      .throwOnError();
    if (r.itens)
      exigir(
        m.source_type === "faq" &&
          hashDoCorpo(itens) ===
            hashDoCorpo(r.itens.map((i) => ({ question: i.pergunta, answer: i.resposta }))),
      );
    return { estado: hashDoCorpo([m, itens]), versao: m.created_at };
  }
  if (r.recurso === "fluxo") {
    const { data: f } = await c.db
      .from("followup_flow_pointers")
      .select("updated_at,name,draft_graph,trigger_config,handoff_policy,send_when_assigned")
      .eq("organization_id", c.org)
      .eq("id", p.id)
      .eq("surface", "followup")
      .eq("status", "draft")
      .is("active_version_id", null)
      .maybeSingle()
      .throwOnError();
    exigir(f);
    if (r.etapas)
      exigir(
        hashDoCorpo(f.draft_graph) === hashDoCorpo(desenharFluxo(r)) &&
          f.handoff_policy === "pause" &&
          !f.send_when_assigned &&
          hashDoCorpo(f.trigger_config) === hashDoCorpo({ kind: "manual", cancel_on_reply: true }),
      );
    return { estado: hashDoCorpo(f), versao: f.updated_at };
  }
  const { data: a } = await c.db
    .from("automation_rules")
    .select("updated_at,name,trigger_event,trigger_config,conditions,actions,is_active")
    .eq("organization_id", c.org)
    .eq("id", p.id)
    .maybeSingle()
    .throwOnError();
  exigir(a);
  const { is_active, updated_at, ...campos } = a;
  exigir(!is_active && hashDoCorpo(campos) === hashDoCorpo(montarRegra(r, p.fluxo_id, p.destino)));
  return { estado: hashDoCorpo(a), versao: updated_at };
}
export async function revisarRecurso(c: ContextoPlano, p: PassoEmpresa, incerto: boolean) {
  const id = await localizar(c, p.conteudo);
  if (p.conteudo.recurso === "agente" && p.conteudo.ferramentas?.length)
    await validarFerramentasDoRascunho(c.org, p.conteudo.ferramentas);
  if (!id) {
    exigir(p.modo === "criar", mudou);
    return;
  }
  exigir(id === p.id, mudou);
  const v = await estadoDoRecurso(c, p);
  exigir((incerto && !v.vincular) || v.estado === p.anterior, mudou);
}
export async function conferirRecurso(c: ContextoPlano, p: PassoEmpresa) {
  exigir((await localizar(c, p.conteudo)) === p.id, mudou);
  const v = await estadoDoRecurso(c, p);
  exigir(!v.vincular && (p.modo !== "usar" || p.anterior === v.estado), mudou);
  return { id: p.id, versao: v.versao, estado: v.estado };
}
