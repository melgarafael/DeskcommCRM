import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { escolherVersoesDaTela } from "@/lib/ai/agents/versoes-da-tela";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { fluxoPedeAgente } from "@/lib/followup/agent-followup-gate";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { validateFlowForPublish } from "@/lib/followup/validate-publish";
import { actionSchema } from "@/lib/schemas/webhooks";
import { montarRevisao } from "./plano";
import { acesso, Impedimento, mudou, regraInterna, type ContextoPlano } from "./preparar-plano";
import type { Passo, nomesDaRotina } from "./plano";

type Nomes = z.infer<typeof nomesDaRotina>;
type Vinculo = Extract<Passo, { tipo: "vinculo_da_regra" }>;
const selecionar =
  "Confira o nome exato do agente, da automação e do follow-up. Cada nome precisa identificar um único recurso.";
const revisar =
  "Revise as ações no editor. A ligação pela conversa está disponível para uma regra pausada com ações de etiqueta ou tarefa, quando o agente já lista esse follow-up.";
const acoesSchema = z.array(
  z.looseObject({ type: z.string(), config: z.record(z.string(), z.unknown()) }),
);
const usoSchema = z.object({
  enabled: z.boolean().optional(),
  flow_pointer_ids: z.array(z.string()).optional(),
});

function unica<T>(linhas: T[]) {
  if (linhas.length !== 1) throw new Impedimento(selecionar);
  return linhas[0]!;
}

function uso(versao: { version_number: number; followup: unknown } | null, fluxo: string) {
  if (!versao) return null;
  const config = usoSchema.safeParse(versao.followup);
  return {
    versao: versao.version_number,
    lista_o_fluxo: config.success && !!config.data.flow_pointer_ids?.includes(fluxo),
    habilitado: config.success && config.data.enabled === true,
  };
}

function desenho(valor: unknown) {
  if (valor == null) return null;
  const grafo = flowGraphSchema.safeParse(valor);
  return {
    valido: grafo.success && validateFlowForPublish(grafo.data).ok,
    pede_agente: grafo.success ? fluxoPedeAgente(grafo.data) : null,
  };
}

async function carregar(c: ContextoPlano, nomes: Nomes) {
  await Promise.all(["ai_agents", "automation_rules", "followup_flows"].map((r) => acesso(c, r)));
  const [a, r, f] = await Promise.all([
    c.db
      .from("ai_agents")
      .select("id,name,paused_at,published_version_id")
      .eq("organization_id", c.org)
      .is("archived_at", null)
      .eq("name", nomes.agente)
      .limit(2)
      .throwOnError(),
    c.db
      .from("automation_rules")
      .select("id,name,updated_at,is_active,trigger_event,conditions,actions")
      .eq("organization_id", c.org)
      .eq("name", nomes.regra)
      .limit(2)
      .throwOnError(),
    c.db
      .from("followup_flow_pointers")
      .select("id,name,status,active_version_id,draft_graph,updated_at")
      .eq("organization_id", c.org)
      .eq("surface", "followup")
      .eq("name", nomes.fluxo)
      .limit(2)
      .throwOnError(),
  ]);
  const agente = unica(a.data),
    regra = unica(r.data),
    fluxo = unica(f.data);
  const versoes = () =>
    c.db
      .from("ai_agent_versions")
      .select("id,version_number,status,followup")
      .eq("organization_id", c.org)
      .eq("agent_id", agente.id);
  const [rascunhos, publicada, ativa] = await Promise.all([
    versoes()
      .eq("status", "draft")
      .order("version_number", { ascending: false })
      .limit(1)
      .throwOnError(),
    agente.published_version_id
      ? versoes().eq("id", agente.published_version_id).maybeSingle().throwOnError()
      : null,
    fluxo.active_version_id
      ? c.db
          .from("followup_flow_versions")
          .select("graph")
          .eq("organization_id", c.org)
          .eq("pointer_id", fluxo.id)
          .eq("id", fluxo.active_version_id)
          .maybeSingle()
          .throwOnError()
      : null,
  ]);
  const { draft, published } = escolherVersoesDaTela(
    [...rascunhos.data, ...(publicada?.data ? [publicada.data] : [])],
    agente.published_version_id,
  );
  const rascunho = uso(draft, fluxo.id),
    publicado = uso(published, fluxo.id);
  const resultado = acoesSchema.safeParse(regra.actions);
  const acoes = resultado.success ? resultado.data : null;
  const inicia =
    acoes?.some(
      (a) =>
        a.type === "start_message_flow" &&
        (a.config.surface ?? "followup") === "followup" &&
        a.config.flow_pointer_id === fluxo.id,
    ) ?? null;
  const podeVincular =
    fluxo.status !== "archived" &&
    (rascunho ?? publicado)?.lista_o_fluxo === true &&
    !regra.is_active &&
    acoes !== null &&
    acoes.length > 0 &&
    acoes.length < 10 &&
    acoes.every((a) => {
      if (a.type !== "add_tag" && a.type !== "create_task") return false;
      const nativa = actionSchema.safeParse(a);
      return nativa.success && hashDoCorpo(nativa.data) === hashDoCorpo(a);
    });
  const etiqueta = regraInterna.shape.conditions.safeParse(regra.conditions);
  const leitura = {
    agente: { nome: agente.name, pausado: !!agente.paused_at, rascunho, publicado },
    automacao: {
      nome: regra.name,
      ativa: regra.is_active,
      evento: regra.trigger_event,
      filtro: etiqueta.success
        ? { etiqueta_exigida_no_contato: etiqueta.data[0].value }
        : Array.isArray(regra.conditions) && regra.conditions.length === 0
          ? "sem_condicoes"
          : "revisar_no_editor",
      inicia_o_fluxo: inicia,
    },
    followup: {
      nome: fluxo.name,
      estado: fluxo.status,
      rascunho: desenho(fluxo.draft_graph),
      publicado: desenho(ativa?.data?.graph),
    },
    pode_preparar_vinculo_na_regra: podeVincular,
    execucao_consultada: false,
  };
  return { agente, regra, fluxo, acoes, leitura };
}

export async function conferirRotina(c: ContextoPlano, nomes: Nomes) {
  const { agente, regra, fluxo, leitura } = await carregar(c, nomes);
  return {
    leitura,
    referencias: [
      { nome: agente.name, href: "/app/ai/agents/" + agente.id },
      { nome: regra.name, href: "/app/webhooks/automacoes/" + regra.id },
      { nome: fluxo.name, href: "/app/ai/followups/" + fluxo.id },
    ],
  };
}

function iniciar(fluxo: string) {
  return {
    type: "start_message_flow",
    config: { surface: "followup", flow_pointer_id: fluxo, replace_live_flow: false },
  };
}

export async function proporVinculo(c: ContextoPlano, nomes: Nomes) {
  const { agente, regra, fluxo, acoes, leitura } = await carregar(c, nomes);
  if (!leitura.pode_preparar_vinculo_na_regra || !acoes) throw new Impedimento(revisar);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 900000).toISOString(),
    fuso: "UTC",
    publico: null,
    conferidos: [],
    passos: [
      {
        tipo: "vinculo_da_regra",
        nomes,
        id: regra.id,
        agente: agente.id,
        fluxo: fluxo.id,
        ativa: false,
        versao: regra.updated_at,
        contexto: hashDoCorpo({ agente: leitura.agente, fluxo: fluxo.updated_at }),
        resultado: hashDoCorpo([...acoes, iniciar(fluxo.id)]),
      },
    ],
  });
}

export async function aplicarVinculo(
  c: ContextoPlano,
  p: Vinculo,
  origem: string,
  antes: () => Promise<void>,
) {
  const { agente, regra, fluxo, acoes, leitura } = await carregar(c, p.nomes);
  if (
    !acoes ||
    !leitura.pode_preparar_vinculo_na_regra ||
    agente.id !== p.agente ||
    regra.id !== p.id ||
    fluxo.id !== p.fluxo ||
    regra.updated_at !== p.versao ||
    hashDoCorpo({ agente: leitura.agente, fluxo: fluxo.updated_at }) !== p.contexto
  )
    throw new Impedimento(mudou);
  const actions = [...acoes, iniciar(fluxo.id)];
  if (hashDoCorpo(actions) !== p.resultado) throw new Impedimento(mudou);
  await antes();
  const resposta = await PATCH(
    new NextRequest(new URL("/api/v1/automation-rules/" + p.id, origem), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actions }),
    }),
    {
      params: Promise.resolve({ id: p.id }),
      revisao: { empresa: c.org, usuario: c.usuario, versao: p.versao, ativa: false },
    },
  );
  if (!resposta.ok) throw new Impedimento(resposta.status === 409 ? mudou : revisar);
}
export async function conferirVinculo(c: ContextoPlano, p: Vinculo) {
  const { agente, regra, fluxo, leitura } = await carregar(c, p.nomes);
  if (
    agente.id !== p.agente ||
    regra.id !== p.id ||
    fluxo.id !== p.fluxo ||
    regra.updated_at === p.versao ||
    regra.is_active ||
    !leitura.automacao.inicia_o_fluxo ||
    hashDoCorpo({ agente: leitura.agente, fluxo: fluxo.updated_at }) !== p.contexto ||
    hashDoCorpo(regra.actions) !== p.resultado
  )
    throw new Impedimento(mudou);
  return { id: p.id, versao: regra.updated_at };
}
