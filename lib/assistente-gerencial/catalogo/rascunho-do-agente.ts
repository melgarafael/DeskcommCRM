import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { aplicarEdicaoNoPrompt } from "@/lib/ai/agents/editar-prompt";
import { escolherVersoesDaTela } from "@/lib/ai/agents/versoes-da-tela";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { montarRevisao } from "./plano";
import { Impedimento, mudou, type ContextoPlano } from "./preparar-plano";
import type { pedidoDoAgente, PassoDoAgente, ReciboDoPasso } from "./plano";

const semAgente = "Abra o agente ou informe seu nome exato.";
const semRascunho = "Abra o agente e salve um rascunho para continuar.";
type Pedido = z.infer<typeof pedidoDoAgente>;
type Alvo = { id: string } | { nome: string | null; caminho: string };

async function autorizar(c: ContextoPlano) {
  const a = await requireRole("admin", { requestId: c.requestId, resource: "ai_agents" });
  if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
}
async function rascunho(c: ContextoPlano, alvo: Alvo) {
  await autorizar(c);
  const busca = c.db
    .from("ai_agents")
    .select("id,name,published_version_id")
    .eq("organization_id", c.org)
    .is("archived_at", null);
  const id =
    "id" in alvo
      ? alvo.id
      : !alvo.nome && /^\/app\/ai\/agents\/([^/]+)\/?$/.exec(alvo.caminho)?.[1];
  const q =
    id && z.uuid().safeParse(id).success
      ? busca.eq("id", id)
      : "nome" in alvo && alvo.nome
        ? busca.eq("name", alvo.nome)
        : null;
  if (!q) throw new Impedimento(semAgente);
  const { data: agentes } = await q.limit(2).throwOnError();
  if (agentes.length !== 1) throw new Impedimento(semAgente);
  const agente = agentes[0]!;
  const { data: versoes } = await c.db
    .from("ai_agent_versions")
    .select("id,status,version_number")
    .eq("organization_id", c.org)
    .eq("agent_id", agente.id)
    .throwOnError();
  const { draft } = escolherVersoesDaTela(versoes, agente.published_version_id);
  if (!draft || draft.id === agente.published_version_id) throw new Impedimento(semRascunho);
  // A tabela de versões não possui updated_at. xmin identifica a revisão de toda a linha.
  const { rows } = await getRequestPool().query<{ revisao: string; texto: string; criado: Date }>(
    `select xmin::text as revisao, system_prompt as texto, created_at as criado from ai_agent_versions
      where organization_id = $1 and agent_id = $2 and id = $3 and status = 'draft'`,
    [c.org, agente.id, draft.id],
  );
  if (!rows[0]) throw new Impedimento(mudou);
  return { ...rows[0], agente, draft };
}
function textoEditado(atual: string, op: Extract<Pedido["operacao"], { tipo: "instrucao" }>) {
  const r = aplicarEdicaoNoPrompt(
    atual,
    op.trecho === null
      ? { anexar_ao_final: op.texto }
      : { substituicoes: [{ procurar: op.trecho, substituir_por: op.texto }] },
  );
  if (!r.ok) throw new Impedimento("Confira o trecho e o tamanho das instruções no rascunho.");
  return r.texto;
}
export async function proporAgente(c: ContextoPlano, caminho: string, pedido: Pedido) {
  const f = await rascunho(c, { nome: pedido.nome, caminho });
  const op = pedido.operacao;
  const passo: PassoDoAgente = {
    tipo: "agente",
    id: f.agente.id,
    nome: f.agente.name,
    numero: f.draft.version_number,
    rascunho: f.draft.id,
    revisao: f.revisao,
    operacao: op,
    resultado: op.tipo === "teste" ? randomUUID() : hashDoCorpo(textoEditado(f.texto, op)),
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    fuso: "UTC",
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [passo],
    conferidos: [],
    publico: null,
  });
}
export async function executarAgente(
  c: ContextoPlano,
  p: PassoDoAgente,
  antes: () => Promise<void>,
) {
  const f = await rascunho(c, { id: p.id });
  if (p.rascunho !== f.draft.id || p.revisao !== f.revisao || p.nome !== f.agente.name)
    throw new Impedimento(mudou);
  if (p.operacao.tipo === "teste") {
    if (process.env.INTERNAL_AGENT_RUN_STUB === "true")
      throw new Impedimento("O teste com modelo real está desativado nesta instalação.");
    const { testarVersaoDoAgente } = await import("@/lib/ai/agents/teste-da-versao");
    await antes();
    const r = await testarVersaoDoAgente(createAdminClient(), {
      orgId: c.org,
      agentId: p.id,
      versionId: p.rascunho,
      idDaPreviaRevisada: p.resultado,
      pedido: { sample_message: p.operacao.fala },
      ator: { userId: c.usuario, apiTokenId: null, requestId: c.requestId },
    });
    if (!r.ok && r.codigo !== "conflict") throw new Impedimento(r.mensagem);
    return;
  }
  const texto = textoEditado(f.texto, p.operacao);
  if (hashDoCorpo(texto) !== p.resultado) throw new Impedimento(mudou);
  const { salvarInstrucaoRevisada } = await import("@/lib/ai/agents/edicao");
  await antes();
  if (
    !(await salvarInstrucaoRevisada({
      org: c.org,
      agente: p.id,
      versao: p.rascunho,
      revisao: p.revisao,
      texto,
      ator: { userId: c.usuario, apiTokenId: null, requestId: c.requestId },
    }))
  )
    throw new Impedimento(mudou);
}
export async function conferirAgente(c: ContextoPlano, p: PassoDoAgente): Promise<ReciboDoPasso> {
  const f = await rascunho(c, { id: p.id });
  if (f.draft.id !== p.rascunho || f.agente.name !== p.nome) throw new Impedimento(mudou);
  if (p.operacao.tipo === "instrucao") {
    if (hashDoCorpo(f.texto) !== p.resultado) throw new Impedimento(mudou);
    return { id: p.rascunho, versao: f.criado.toISOString() };
  }
  if (f.revisao !== p.revisao) throw new Impedimento(mudou);
  const { data } = await c.db
    .from("ai_agent_runs")
    .select("completed_at,input_text,output_text,error_code,status")
    .eq("organization_id", c.org)
    .eq("agent_id", p.id)
    .eq("agent_version_id", p.rascunho)
    .eq("id", p.resultado)
    .eq("is_dry_run", true)
    .maybeSingle()
    .throwOnError();
  if (data?.status !== "completed" || !data.completed_at || data.input_text !== p.operacao.fala)
    throw new Impedimento("Confira a execução do teste no editor do agente.");
  return {
    id: p.resultado,
    versao: data.completed_at,
    previa: { texto: data.output_text, bloqueada: data.error_code === "preview_blocked" },
  };
}
