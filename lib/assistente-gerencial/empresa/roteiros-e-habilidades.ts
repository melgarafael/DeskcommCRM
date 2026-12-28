import "server-only";
import { z } from "zod";
import { HEADER_VERSAO_RASCUNHO } from "@/lib/visual/versao-do-rascunho";
import type { PassoNativo } from "./operacoes-schema";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { base, validar, recibo, requisicaoInterna as req, type Acao } from "./internas-base";
import type { Sessao } from "./acesso";
type Roteiro = Acao<"roteiro_de_atendimento">;
type Habilidade = Acao<"editar_habilidade">;

export function grafoDoRoteiro(q: Roteiro) {
  const nodes = [
    { type: "trigger", label: "Início", config: {} },
    ...q.perguntas.map((question, i) => ({
      type: "collect",
      label: "Pergunta " + (i + 1),
      config: {
        key: "pergunta_" + (i + 1),
        type: "text",
        label: question.slice(0, 80),
        question,
        required: true,
        permite_correcao: true,
      },
    })),
    { type: "end", label: "Fim", config: { outcome: "custom", ao_finalizar: { tipo: "nada" } } },
  ].map((n, i) => ({ ...n, id: "passo_" + i, position: { x: i * 300, y: 120 } }));
  return flowGraphSchema.parse({
    nodes,
    edges: nodes.slice(1).map((n, i) => ({
      id: "ligacao_" + i,
      source: nodes[i]!.id,
      target: n.id,
      priority: 0,
      condition: { type: "always" },
    })),
  });
}
async function roteiros(c: Sessao, q: Roteiro | Edicao) {
  const db = await createClient();
  return (
    await db
      .from("followup_flow_pointers")
      .select(
        "id,status,updated_at,active_version_id,draft_graph,trigger_config,handoff_policy,send_when_assigned",
      )
      .eq("organization_id", c.org)
      .eq("surface", "atendimento")
      .eq("name", q.nome)
      .limit(2)
      .throwOnError()
  ).data;
}
export async function prepararRoteiro(c: Sessao, q: Roteiro) {
  validar(
    !(await roteiros(c, q)).length,
    "Já existe um roteiro com esse nome. Confira o rascunho existente.",
  );
  return base(c.org, grafoDoRoteiro(q));
}
export async function gravarRoteiro(c: Sessao, q: Roteiro, id: string) {
  const { POST } = await import("@/app/api/v1/ai/followup-flows/route");
  const novo = await recibo(
    await POST(req(c, "ai/followup-flows", { surface: "atendimento", name: q.nome }), {
      params: Promise.resolve({}),
      revisao: { empresa: c.org, usuario: c.usuario, id, grafo: grafoDoRoteiro(q) },
    }),
  );
  validar(novo === id);
  return novo;
}
export async function conferirRoteiro(c: Sessao, q: Roteiro, id: string) {
  const rows = await roteiros(c, q);
  const a = rows[0];
  validar(
    rows.length === 1 &&
      a?.id === id &&
      a.status === "draft" &&
      a.trigger_config?.kind === "manual" &&
      a.handoff_policy === "pause" &&
      a.send_when_assigned === false &&
      hashDoCorpo(a.draft_graph) === hashDoCorpo(grafoDoRoteiro(q)),
  );
  return a;
}
async function habilidade(c: Sessao, q: Habilidade) {
  const db = await createClient();
  const { data: p } = await db
    .from("skill_pointers")
    .select("version_id")
    .eq("organization_id", c.org)
    .eq("name", q.nome)
    .maybeSingle()
    .throwOnError();
  validar(p, "Indique uma habilidade instalada na empresa.");
  const { data: v } = await db
    .from("skill_versions")
    .select("id,description,matcher,body,manifest")
    .eq("organization_id", c.org)
    .eq("name", q.nome)
    .eq("id", p.version_id)
    .maybeSingle()
    .throwOnError();
  validar(
    v && Array.isArray(v.manifest) && v.manifest.length === 0,
    "Para editar um pacote com anexos ou uma habilidade compartilhada, abra a tela de habilidades.",
  );
  return v;
}
export async function prepararHabilidade(c: Sessao, q: Habilidade) {
  const v = await habilidade(c, q);
  validar(v.body !== q.instrucao, "A instrução já está configurada.");
  return base(v.id, v);
}
export async function gravarHabilidade(c: Sessao, q: Habilidade, alvo: string) {
  const v = await habilidade(c, q);
  validar(v.id === alvo);
  const { PUT } = await import("@/app/api/v1/ai/skills/[name]/route");
  const res = await PUT(
    req(
      c,
      "ai/skills/" + q.nome,
      { body: q.instrucao, description: v.description, matcher: v.matcher },
      "PUT",
    ),
    { params: Promise.resolve({ name: q.nome }) },
  );
  validar(res.ok, "Não foi possível confirmar a versão. Confira a habilidade na tela.");
  return (await res.json()).data.version_id as string;
}
export async function conferirHabilidade(c: Sessao, q: Habilidade, alvo: string, id: string) {
  const a = await habilidade(c, q);
  const db = await createClient();
  const { data: v } = await db
    .from("skill_versions")
    .select("description,matcher")
    .eq("organization_id", c.org)
    .eq("name", q.nome)
    .eq("id", alvo)
    .single()
    .throwOnError();
  validar(
    a.id === id &&
      id !== alvo &&
      a.body === q.instrucao &&
      v.description === a.description &&
      hashDoCorpo(v.matcher) === hashDoCorpo(a.matcher),
  );
  return { id, alvo };
}

type Edicao = Acao<"alterar_pergunta">;
export function trocarPergunta(grafo: unknown, q: Edicao) {
  const g = flowGraphSchema.parse(grafo);
  validar(
    hashDoCorpo(g) === hashDoCorpo(grafo),
    "Abra o editor para preservar os campos deste roteiro.",
  );
  const coleta = z.object({ question: z.string(), label: z.string().optional() });
  const alvo = g.nodes.filter(
    (n) => n.type === "collect" && coleta.safeParse(n.config).data?.question === q.atual,
  );
  const n = alvo[0];
  validar(
    n && alvo.length === 1 && q.atual !== q.nova,
    "Indique uma pergunta única e um novo texto diferente.",
  );
  const rotulo = coleta.parse(n.config).label;
  const config = {
    ...n.config,
    question: q.nova,
    ...(rotulo === q.atual.slice(0, 80) && { label: q.nova.slice(0, 80) }),
  };
  return flowGraphSchema.parse({
    ...g,
    nodes: g.nodes.map((no) => (no === n ? { ...no, config } : no)),
  });
}
async function rascunho(c: Sessao, q: Edicao) {
  const rows = await roteiros(c, q);
  const a = rows[0];
  validar(
    rows.length === 1 && a && a.status === "draft" && !a.active_version_id && a.updated_at,
    "Escolha um único rascunho de atendimento ainda não publicado.",
  );
  return a;
}
function assinatura(a: Awaited<ReturnType<typeof rascunho>>, grafo: unknown) {
  return hashDoCorpo({
    id: a.id,
    grafo,
    gatilho: a.trigger_config,
    pausa: a.handoff_policy,
    atribuicao: a.send_when_assigned,
  });
}
export async function prepararPergunta(c: Sessao, q: Edicao) {
  const a = await rascunho(c, q);
  const grafo = trocarPergunta(a.draft_graph, q);
  return { alvo: a.id, anterior: null, valor_anterior: a.updated_at, base: assinatura(a, grafo) };
}
export async function alterarPergunta(c: Sessao, q: Edicao, p: PassoNativo) {
  const a = await rascunho(c, q);
  validar(a.id === p.alvo && a.updated_at === p.valor_anterior);
  const grafo = trocarPergunta(a.draft_graph, q);
  validar(assinatura(a, grafo) === p.base);
  const { PATCH } = await import("@/app/api/v1/ai/followup-flows/[id]/route");
  const r = req(c, "ai/followup-flows/" + a.id, { draft_graph: grafo }, "PATCH");
  r.headers.set(HEADER_VERSAO_RASCUNHO, a.updated_at);
  const id = await recibo(await PATCH(r, { params: Promise.resolve({ id: a.id }) }));
  validar(id === a.id);
  return id;
}
export async function conferirPergunta(c: Sessao, q: Edicao, p: PassoNativo, id: string) {
  const a = await rascunho(c, q);
  validar(
    a.id === id &&
      id === p.alvo &&
      a.updated_at !== p.valor_anterior &&
      assinatura(a, a.draft_graph) === p.base,
  );
  return a;
}
