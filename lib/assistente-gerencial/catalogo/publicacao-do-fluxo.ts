import "server-only";
import { configuracaoParaAtivacao } from "./ativacao-com-acompanhamento";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { POST as publicar } from "@/app/api/v1/ai/followup-flows/[id]/publish/route";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { triggerConfigSchema } from "@/lib/followup/api-schemas";
import { rotuloDoGatilho } from "@/lib/followup/rotulo-do-gatilho";
import { resumoDoNo } from "@/lib/followup/eventos-legiveis";
import { HEADER_VERSAO_RASCUNHO } from "@/lib/visual/versao-do-rascunho";
import { montarRevisao } from "./plano";
import { acesso, conferirRegra, Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import type { Passo } from "./plano";

type Publicacao = Extract<Passo, { tipo: "publicacao" }>;
export const pedidoDePublicacao = z.strictObject({
  nome: z.string().trim().min(1).max(200).nullable(),
  ativar_regra: z.string().trim().min(1).max(200).nullable(),
});
const localizar = "Abra o acompanhamento ou informe um nome que identifique apenas um fluxo.";
const invalido = "Confira o desenho e o gatilho do acompanhamento no editor.";
async function ficha(c: ContextoPlano, alvo: { id: string } | { nome: string }) {
  await acesso(c, "followup_flows");
  const q = c.db
    .from("followup_flow_pointers")
    .select("id,name,updated_at,status,active_version_id,draft_graph,trigger_config")
    .eq("organization_id", c.org)
    .eq("surface", "followup");
  const { data } = await ("id" in alvo ? q.eq("id", alvo.id) : q.eq("name", alvo.nome))
    .limit(2)
    .throwOnError();
  if (data.length !== 1 || !data[0] || !["draft", "active"].includes(data[0].status))
    throw new Impedimento(localizar);
  return data[0];
}
async function versao(c: ContextoPlano, id: string, publicada: string) {
  const { data } = await c.db
    .from("followup_flow_versions")
    .select("graph,created_at")
    .eq("organization_id", c.org)
    .eq("pointer_id", id)
    .eq("id", publicada)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  return data;
}
// A revisão exibe alguns nomes, mas confere a identidade e a versão de todos os vínculos.
async function vinculos(c: ContextoPlano, id: string, tipo: "regras" | "agentes") {
  const linhas: { id: string; name: string; updated_at: string }[] = [];
  for (;;) {
    const q =
      tipo === "regras"
        ? c.db
            .from("automation_rules")
            .select("id,name,updated_at")
            .eq("organization_id", c.org)
            .eq("is_active", true)
            .contains(
              "actions",
              JSON.stringify([{ type: "start_message_flow", config: { flow_pointer_id: id } }]),
            )
        : c.db
            .from("ai_agents")
            .select(
              "id,name,updated_at,v:ai_agent_versions!ai_agents_published_version_id_fkey!inner(id)",
            )
            .eq("organization_id", c.org)
            .is("paused_at", null)
            .is("archived_at", null)
            .eq("v.organization_id", c.org)
            .eq("v.status", "published")
            .contains("v.followup", { enabled: true, flow_pointer_ids: [id] });
    const ultimo = linhas.at(-1);
    const { data } = await (ultimo ? q.gt("id", ultimo.id) : q)
      .order("id")
      .limit(100)
      .throwOnError();
    linhas.push(...data);
    if (data.length < 100) break;
  }
  return {
    total: linhas.length,
    nomes: linhas.slice(0, 6).map((l) => l.name),
    hash: hashDoCorpo(linhas),
  };
}
async function alcance(c: ContextoPlano, g: z.infer<typeof triggerConfigSchema>) {
  const itens: { rotulo: string; valor: string }[] = [];
  const campo = (rotulo: string, valor: string | number) =>
    itens.push({ rotulo, valor: String(valor) });
  if (g.kind === "silence" || g.kind === "inbound_after_silence") {
    campo("Tempo mínimo em minutos", g.params.threshold_minutes);
    if (g.params.segments?.length) campo("Etiquetas do contato", g.params.segments.join(", "));
    if (g.kind === "silence") {
      if (g.params.max_silence_minutes)
        campo("Tempo máximo em minutos", g.params.max_silence_minutes);
      if (g.params.reentry_pause_minutes)
        campo(
          g.params.reentry_pause_basis === "ultimo_envio"
            ? "Minutos desde o último envio"
            : "Pausa de reentrada em minutos",
          g.params.reentry_pause_minutes,
        );
      if (g.params.max_enrollments_por_contato)
        campo("Inscrições por contato", g.params.max_enrollments_por_contato);
      if (g.params.exige_resposta_da_equipe) campo("Resposta anterior da equipe", "Obrigatória");
    }
  }
  if (g.kind === "lead_created") {
    if (g.params?.tag) campo("Etiqueta do contato", g.params.tag);
    if (g.params?.pipeline_id) {
      await acesso(c, "pipelines");
      const { data } = await c.db
        .from("crm_pipelines")
        .select("name")
        .eq("organization_id", c.org)
        .eq("id", g.params.pipeline_id)
        .maybeSingle()
        .throwOnError();
      if (!data) throw new Impedimento(invalido);
      campo("Funil", data.name);
    }
  }
  if (g.kind === "stage_change") {
    await acesso(c, "pipeline_stages");
    for (const [rotulo, id] of [
      ["Etapa do funil", g.params.stage_id],
      ["Mover ao receber resposta", g.move_to_stage_on_reply],
    ] as const) {
      if (!id) continue;
      const { data } = await c.db
        .from("crm_stages")
        .select("name")
        .eq("organization_id", c.org)
        .eq("id", id)
        .maybeSingle()
        .throwOnError();
      if (!data) throw new Impedimento(invalido);
      campo(rotulo, data.name);
    }
  }
  if (g.kind === "appointment_no_show" && g.params?.event_type_ids?.length) {
    await acesso(c, "agenda_tipos");
    const ids = [...new Set(g.params.event_type_ids)];
    const { data } = await c.db
      .from("calendar_event_types")
      .select("id,name")
      .eq("organization_id", c.org)
      .in("id", ids)
      .order("id")
      .throwOnError();
    if (data.length !== ids.length) throw new Impedimento(invalido);
    campo("Tipos de agendamento", data.map((l) => l.name).join(", "));
  }
  return itens;
}
async function revisar(
  c: ContextoPlano,
  alvo: { id: string } | { nome: string },
  regra: string | null,
): Promise<{ passo: Publicacao; jaPublicado: boolean }> {
  const f = await ficha(c, alvo);
  const grafo = flowGraphSchema.safeParse(f.draft_graph);
  const gatilho = triggerConfigSchema.safeParse(f.trigger_config ?? { kind: "manual" });
  if (!grafo.success || !gatilho.success || !rotuloDoGatilho(gatilho.data.kind))
    throw new Impedimento(invalido);
  const hash = hashDoCorpo(f.draft_graph);
  const jaPublicado = Boolean(
    f.active_version_id && hashDoCorpo((await versao(c, f.id, f.active_version_id)).graph) === hash,
  );
  if (jaPublicado && !regra) throw new Impedimento("Este desenho já é a versão publicada.");
  await Promise.all(["automation_rules", "ai_agents"].map((recurso) => acesso(c, recurso)));
  const [regras, agentes] = await Promise.all([
    vinculos(c, f.id, "regras"),
    vinculos(c, f.id, "agentes"),
  ]);
  let seguinte: Publicacao["seguinte"] = null;
  if (regra) {
    const { data } = await c.db
      .from("automation_rules")
      .select("id,name,is_active,actions,conditions,trigger_config,trigger_event,updated_at")
      .eq("organization_id", c.org)
      .eq("name", regra)
      .limit(2)
      .throwOnError();
    const r = data[0];
    if (
      data.length !== 1 ||
      !r ||
      configuracaoParaAtivacao(r).inicio.config.flow_pointer_id !== f.id
    )
      throw new Impedimento(
        "Confira o nome da regra pausada e seu vínculo com este acompanhamento.",
      );
    if (r.is_active && jaPublicado)
      throw new Impedimento(
        "O acompanhamento já está publicado e a regra vinculada já está ativa.",
      );
    // Uma regra já ativa passará a consumir a nova publicação. O alcance acima já a inclui.
    if (!r.is_active) seguinte = { id: r.id, nome: r.name, versao: r.updated_at };
  }
  return {
    jaPublicado,
    passo: {
      tipo: "publicacao",
      id: f.id,
      nome: f.name,
      versao: f.updated_at,
      anterior: f.active_version_id,
      hash,
      seguinte,
      regras,
      agentes,
      alcance: await alcance(c, gatilho.data),
      gatilho: rotuloDoGatilho(gatilho.data.kind) ?? gatilho.data.kind,
      passos: grafo.data.nodes.slice(0, 10).map((n) => {
        const texto = n.type === "action" && n.config.mode === "text" ? ": " + n.config.body : "";
        const linha = n.label + " · " + resumoDoNo(n).resumo + texto;
        return linha.length > 220 ? linha.slice(0, 219) + "…" : linha;
      }),
      total: grafo.data.nodes.length,
    },
  };
}
function assinar(c: ContextoPlano, p: Passo) {
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 900000).toISOString(),
    fuso: "UTC",
    publico: null,
    passos: [p],
    conferidos: [],
  });
}
export async function proporPublicacao(
  c: ContextoPlano,
  caminho: string,
  p: z.infer<typeof pedidoDePublicacao>,
) {
  const id = z.uuid().safeParse(/^\/app\/ai\/followups\/([^/]+)\/?$/.exec(caminho)?.[1]);
  if (!p.nome && !id.success) throw new Impedimento(localizar);
  const { passo, jaPublicado } = await revisar(
    c,
    p.nome ? { nome: p.nome } : { id: id.data! },
    p.ativar_regra,
  );
  if (jaPublicado) {
    const ativacao = await revisarAtivacaoSeguinte(c, passo);
    if (!ativacao) throw new Impedimento(mudou);
    return ativacao;
  }
  return assinar(c, passo);
}
export async function publicarRevisado(
  c: ContextoPlano,
  p: Publicacao,
  origem: string,
  antes: () => Promise<void>,
) {
  const atual = await revisar(c, { id: p.id }, p.seguinte?.nome ?? null);
  if (atual.jaPublicado || hashDoCorpo(atual.passo) !== hashDoCorpo(p))
    throw new Impedimento(mudou);
  await antes();
  const resposta = await publicar(
    new NextRequest(new URL("/api/v1/ai/followup-flows/" + p.id + "/publish", origem), {
      method: "POST",
      headers: { [HEADER_VERSAO_RASCUNHO]: p.versao },
    }),
    { params: Promise.resolve({ id: p.id }) },
  );
  if (!resposta.ok) {
    if (resposta.status === 409) throw new Impedimento(mudou);
    if (resposta.status === 422) {
      const { error } = await resposta.json();
      throw new Impedimento(error.details?.errors?.[0]?.message ?? error.message ?? invalido);
    }
    throw new Impedimento("Confira a publicação no editor antes de repetir.");
  }
  const { data } = await resposta.json();
  return {
    publicada: z.uuid().parse(data.active_version_id),
    avisos: z
      .array(z.object({ message: z.string() }))
      .parse(data.avisos ?? [])
      .map((a) => a.message),
  };
}
export async function conferirPublicacao(c: ContextoPlano, p: Publicacao, esperada?: string) {
  const f = await ficha(c, { id: p.id });
  if (
    f.status !== "active" ||
    !f.active_version_id ||
    f.active_version_id === p.anterior ||
    (esperada && f.active_version_id !== esperada)
  )
    throw new Impedimento(mudou);
  const v = await versao(c, p.id, f.active_version_id);
  if (hashDoCorpo(v.graph) !== p.hash) throw new Impedimento(mudou);
  return { id: p.id, versao: v.created_at };
}
export async function revisarAtivacaoSeguinte(c: ContextoPlano, p: Publicacao) {
  const r = p.seguinte;
  if (!r) return;
  const { passo, atual } = await conferirRegra(c, true, { id: r.id });
  if (atual || passo.versao !== r.versao || passo.acompanhamento?.id !== p.id)
    throw new Impedimento(mudou);
  const publicada = await versao(c, p.id, passo.acompanhamento.publicacao);
  if (hashDoCorpo(publicada.graph) !== p.hash) throw new Impedimento(mudou);
  return assinar(c, passo);
}
