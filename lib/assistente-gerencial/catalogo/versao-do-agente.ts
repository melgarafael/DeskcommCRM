import "server-only";
import { randomUUID } from "node:crypto";
import { requireRole } from "@/lib/auth/require-role";
import { impressaoDaVersao } from "@/lib/ai/agents/impressao-da-versao";
import { VERSION_COLUMNS, type LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { reciboDaOperacao } from "../recibo-do-operador";
import { Impedimento, mudou, unico, type ContextoPlano } from "./preparar-plano";
import type { Versao } from "./mudancas-schema";

async function ler(c: ContextoPlano, pedido: Pick<Versao["pedido"], "agente">) {
  const a = await requireRole("admin", { requestId: c.requestId, resource: "ai_agents" });
  if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  const { data } = await c.db
    .from("ai_agents")
    .select("id,paused_at,published_version_id")
    .eq("organization_id", c.org)
    .eq("name", pedido.agente)
    .is("archived_at", null)
    .limit(2)
    .throwOnError();
  const agente = unico(data, "Informe o nome exato de um único agente.");
  const { data: lista } = await c.db
    .from("ai_agent_versions")
    .select("id,version_number,status,published_at")
    .eq("organization_id", c.org)
    .eq("agent_id", agente.id)
    .order("version_number", { ascending: false })
    .throwOnError();
  const publicada = lista.find((v) => v.id === agente.published_version_id);
  if (agente.published_version_id && !publicada) throw new Impedimento(mudou);
  return { agente, lista, publicada };
}
async function conteudo(c: ContextoPlano, id: string, alvo: string) {
  const { data } = await c.db
    .from("ai_agent_versions")
    .select(VERSION_COLUMNS)
    .eq("organization_id", c.org)
    .eq("agent_id", id)
    .eq("id", alvo)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  return data as unknown as LinhaDaVersao;
}
export async function prepararVersao(
  c: ContextoPlano,
  pedido: Versao["pedido"],
  operacao: string = randomUUID(),
): Promise<Versao> {
  const { agente, lista, publicada } = await ler(c, pedido);
  const alvo = lista.find((v) => v.version_number === pedido.numero);
  if (
    !alvo ||
    alvo.id === agente.published_version_id ||
    (pedido.acao === "publicar_agente"
      ? alvo.status !== "draft" || lista.find((v) => v.status === "draft")?.id !== alvo.id
      : !publicada || !alvo.published_at || alvo.version_number >= publicada.version_number)
  )
    throw new Impedimento(
      "Informe a versão exata do rascunho atual ou uma versão anterior já publicada para restaurar.",
    );
  const linha = await conteudo(c, agente.id, alvo.id);
  return {
    tipo: "versao_do_agente",
    operacao,
    pedido,
    id: agente.id,
    alvo: alvo.id,
    impressao: impressaoDaVersao(linha),
    publicada: agente.published_version_id,
    anterior: publicada?.version_number ?? null,
    pausado: !!agente.paused_at,
    modelo: linha.model,
    ferramentas: linha.tool_ids ?? [],
    canal: linha.channel_session_id,
  };
}
export async function revisarVersao(c: ContextoPlano, p: Versao) {
  const r = await prepararVersao(c, p.pedido, p.operacao);
  if (
    r.id !== p.id ||
    r.alvo !== p.alvo ||
    r.impressao !== p.impressao ||
    r.publicada !== p.publicada ||
    r.pausado !== p.pausado
  )
    throw new Impedimento(mudou);
}
export async function gravarVersao(c: ContextoPlano, p: Versao, antes: () => Promise<void>) {
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const { publicarVersao, reverterParaVersao } = await import("@/lib/ai/agents/edicao");
  await revisarVersao(c, p);
  const args = {
    orgId: c.org,
    agentId: p.id,
    versionId: p.alvo,
    ator: { userId: c.usuario, apiTokenId: null, requestId: p.operacao },
  };
  await antes();
  const r =
    p.pedido.acao === "publicar_agente"
      ? await publicarVersao(createAdminClient(), { ...args, impressaoVista: p.impressao })
      : await reverterParaVersao(createAdminClient(), args);
  if (!r.ok) throw new Impedimento(motivoDaPublicacao(r.error));
}
export function motivoDaPublicacao(codigo: string) {
  switch (codigo) {
    case "credential_missing":
    case "credential_not_found":
    case "credential_inactive":
    case "credential_not_validated":
    case "credential_provider_mismatch":
      return "Confira se a credencial da versão está ativa e validada em IA › Provedores.";
    case "channel_session_not_found":
    case "channel_session_offline":
      return "Confira a conexão do canal da versão antes de publicar.";
    case "model_not_found":
      return "O modelo da versão não está disponível. Confira IA › Provedores.";
    case "tool_id_invalid":
      return "Confira as ferramentas da versão no editor do agente.";
    case "version_invalid_state":
    case "existing_version_requires_review":
    case "rascunho_mudou":
    case "version_not_found":
    case "agent_archived":
    case "agent_not_found":
      return mudou;
    default:
      return "Não consegui conferir a publicação. Verifique o histórico de versões do agente antes de repetir.";
  }
}
export async function conferirVersao(c: ContextoPlano, p: Versao) {
  const { agente, publicada } = await ler(c, p.pedido);
  const publicar = p.pedido.acao === "publicar_agente";
  if (
    agente.id !== p.id ||
    !publicada ||
    publicada.id === p.publicada ||
    !!agente.paused_at !== p.pausado ||
    (publicar ? publicada.id !== p.alvo : publicada.version_number <= (p.anterior ?? 0)) ||
    impressaoDaVersao(await conteudo(c, p.id, publicada.id)) !== p.impressao
  )
    throw new Impedimento(mudou);
  const acao = publicar ? "ai_agent.published" : "ai_agent.reverted";
  const recibo = await reciboDaOperacao(c, p.operacao, "ai_agent", acao, p.id);
  const { data } = await createAdminClient()
    .from("api_audit_log")
    .select("metadata")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("resource_id", p.id)
    .eq("action", acao)
    .eq("request_id", p.operacao)
    .maybeSingle()
    .throwOnError();
  const m = data?.metadata as Record<string, unknown> | null;
  if (
    !m ||
    m.previous_version_id !== p.publicada ||
    (publicar
      ? m.version_id !== publicada.id
      : m.from_version_id !== p.alvo || m.new_version_id !== publicada.id)
  )
    throw new Impedimento(mudou);
  return recibo;
}

/** A conversa recebe apenas os aspectos alterados, nunca textos, credenciais ou identificadores internos. */
export async function compararVersoes(c: ContextoPlano, nome: string, numero: number | null) {
  const { agente, lista, publicada } = await ler(c, { agente: nome });
  const alvo = numero === null ? lista[0] : lista.find((v) => v.version_number === numero);
  if (numero !== null && !alvo) throw new Impedimento("Não encontrei essa versão do agente.");
  const diferencas: string[] = [];
  if (alvo && publicada && alvo.id !== publicada.id) {
    const [a, b] = await Promise.all([
      conteudo(c, agente.id, publicada.id),
      conteudo(c, agente.id, alvo.id),
    ]);
    for (const [campo, rotulo] of [
      ["system_prompt", "instruções"],
      ["model", "modelo"],
      ["provider", "provedor"],
      ["tool_ids", "ferramentas"],
      ["channel_session_id", "canal"],
      ["knowledge_source_ids", "materiais"],
      ["pipeline_ids", "funis"],
      ["handoff_tool_enabled", "repasse"],
      ["max_steps", "limite de passos"],
      ["followup", "acompanhamento"],
    ] as const) {
      if (JSON.stringify(a[campo]) !== JSON.stringify(b[campo])) diferencas.push(rotulo);
    }
  }
  return {
    agente: nome,
    pausado: !!agente.paused_at,
    publicada: publicada?.version_number ?? null,
    consultada: alvo?.version_number ?? null,
    situacao: alvo?.status ?? null,
    escopo:
      "Comparação parcial de instruções, modelo, provedor, ferramentas, canal, materiais, funis, repasse, limite de passos e acompanhamento.",
    alteracoes_verificadas: alvo && publicada ? diferencas : null,
    ultimas: lista.slice(0, 10).map((x) => ({ numero: x.version_number, situacao: x.status })),
    parcial: lista.length > 10,
  };
}
