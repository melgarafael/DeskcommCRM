import "server-only";
import { chaveDoPasso } from "./assinatura-do-plano";
import type { ContextoPlano } from "./preparar-plano";
import type { Passo } from "./plano";

type Criacao = Extract<Passo, { tipo: "negocio" | "tarefa" }>;

export function corpoDaTarefa(
  usuario: string,
  p: Extract<Criacao, { tipo: "tarefa" }>,
  lead: string | null,
) {
  return {
    title: p.titulo,
    assigned_to: p.responsavel?.id ?? usuario,
    due_date: p.prazo,
    contact_id: p.contato.id,
    lead_id: lead,
  };
}

function chaveAposRecibo(org: string, base: string, geracao: string) {
  return chaveDoPasso(org, "nova_criacao", [base, geracao]);
}
export function chaveDeCriacao(
  c: ContextoPlano,
  p: Criacao,
  lead: string | null,
  geracao?: string | null,
) {
  if (p.tipo === "tarefa" && p.reposicao)
    return chaveDoPasso(c.org, "reposicao", p.reposicao.execucao);
  const alvo =
    p.tipo === "negocio" ? [p.contato.id, p.funil.id] : corpoDaTarefa(c.usuario, p, lead);
  const base = chaveDoPasso(c.org, p.tipo, alvo);
  return geracao ? chaveAposRecibo(c.org, base, geracao) : base;
}

// Só a preparação pode passar de um recibo concluído para a próxima chave.
// Duas abas antes da mesma gravação escolhem a mesma chave. Depois, nem a
// exclusão do registro muda a chave que já foi assinada para aquele plano.
export async function geracoesDoPlano(c: ContextoPlano, passos: Passo[]) {
  const geracoes: (string | null)[] = passos.map(() => null);
  const responsaveis = new Set<string>();
  const pendentes = new Map<string, { indice: number; base: string }>();
  for (const [i, p] of passos.entries()) {
    if (p.tipo !== "tarefa" && (p.tipo !== "negocio" || p.existente)) continue;
    // Repor uma tarefa omitida pertence à execução original, mesmo em outra sessão.
    if (p.tipo === "tarefa" && p.reposicao) continue;
    const anterior = p.tipo === "tarefa" && p.negocio !== null ? passos[p.negocio] : null;
    // Um negócio ainda por criar terá um ID novo, sem tarefas anteriores.
    if (anterior && (anterior.tipo !== "negocio" || !anterior.existente)) continue;
    const lead = anterior?.tipo === "negocio" ? (anterior.existente?.id ?? null) : null;
    if (p.tipo === "tarefa") responsaveis.add(p.responsavel?.id ?? c.usuario);
    const base = chaveDeCriacao(c, p, lead);
    pendentes.set(base, { indice: i, base });
  }
  while (pendentes.size) {
    const { data } = await c.db
      .from("idempotency_keys")
      .select("key,id,tarefa:response_body->task->>id")
      .eq("organization_id", c.org)
      .in("endpoint", ["/api/v1/leads", "/api/v1/tasks"])
      .eq("status_code", 201)
      .gt("expires_at", new Date().toISOString())
      .in("key", [...pendentes.keys()])
      .throwOnError();
    // Se a tarefa ainda está visível, preserve o recibo para conferi-la pela
    // rota usual. Só avance para outra chave depois de uma exclusão.
    const tarefas = (data ?? []).flatMap(({ tarefa }) =>
      typeof tarefa === "string" ? [tarefa] : [],
    );
    const existentes = tarefas.length
      ? (
          await c.db
            .from("crm_tasks")
            .select("id")
            .eq("organization_id", c.org)
            .in("assigned_to", [...responsaveis])
            .eq("created_by", c.usuario)
            .in("id", tarefas)
            .throwOnError()
        ).data
      : [];
    const anteriores = new Map(pendentes);
    pendentes.clear();
    for (const { key, id, tarefa } of data ?? []) {
      if (existentes.some((t) => t.id === tarefa)) continue;
      const alvo = anteriores.get(key);
      if (!alvo) continue;
      const geracao = chaveDoPasso(c.org, "recibo", id);
      geracoes[alvo.indice] = geracao;
      pendentes.set(chaveAposRecibo(c.org, alvo.base, geracao), alvo);
    }
  }
  return geracoes.some(Boolean) ? geracoes : undefined;
}
