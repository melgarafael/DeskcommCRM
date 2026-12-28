import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { SITUACOES_ABERTAS_DA_TAREFA, type Tarefa } from "@/lib/tarefas/tipos";
import { membrosDaEquipe } from "./fila-do-operador";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import type { consultaTarefas, PassoEditarTarefa } from "./tarefas-da-equipe-schema";

export type AlvoTarefa = Omit<PassoEditarTarefa, "operacao" | "tipo" | "depois">;
export type TarefasConsultadas = Map<string, AlvoTarefa>;
type Equipe = Awaited<ReturnType<typeof membrosDaEquipe>>;
type Filtro = z.infer<typeof consultaTarefas>;
type Linha = Pick<
  Tarefa,
  | "id"
  | "title"
  | "status"
  | "priority"
  | "due_date"
  | "assigned_to"
  | "updated_at"
  | "contact_id"
  | "lead_id"
  | "recurrence"
  | "recurrence_source_id"
>;
export function identificar(equipe: Equipe, nome: string) {
  const m = unico(
    equipe.filter(
      (x) => x.full_name?.trim().localeCompare(nome, "pt-BR", { sensitivity: "accent" }) === 0,
    ),
    "Escolha uma única pessoa ativa da equipe pelo nome.",
  );
  return { id: m.user_id, nome: m.full_name!.trim() };
}

// Resolver os vínculos pela sessão, inclusive o contato de uma tarefa vinculada só ao negócio.
// Nenhum título de tarefa com referência oculta é devolvido ao modelo.
async function buscar(c: ContextoPlano, filtro: Filtro | { id: string }) {
  await acesso(c, "crm_tasks");
  const equipe = await membrosDaEquipe(c);
  let q = c.db
    .from("crm_tasks")
    .select<string, Linha>(
      "id,title,status,priority,due_date,assigned_to,updated_at,contact_id,lead_id,recurrence,recurrence_source_id",
    )
    .eq("organization_id", c.org)
    .is("demanda_id", null);
  if ("id" in filtro) q = q.eq("id", filtro.id);
  else {
    if ((filtro.de === "pessoa") !== Boolean(filtro.pessoa))
      throw new Impedimento("Informe de quem são as tarefas.");
    if (filtro.titulo) q = q.ilike("title", "%" + termo(filtro.titulo) + "%");
    if (filtro.de === "minhas") q = q.eq("assigned_to", c.usuario);
    if (filtro.de === "sem_responsavel") q = q.is("assigned_to", null);
    if (filtro.pessoa) q = q.eq("assigned_to", identificar(equipe, filtro.pessoa).id);
    if (filtro.situacao === "abertas" || filtro.situacao === "atrasadas") {
      q = q.in("status", [...SITUACOES_ABERTAS_DA_TAREFA]);
      if (filtro.situacao === "atrasadas") q = q.lt("due_date", new Date().toISOString());
    } else if (filtro.situacao !== "todas") q = q.eq("status", filtro.situacao);
  }
  const { data } = await q.order("due_date").order("id").limit(21).throwOnError();
  const linhas = data.slice(0, 20);
  const negocios = new Map<string, { title: string; contact_id: string | null }>();
  const ids = linhas.flatMap((x) => (x.lead_id ? [x.lead_id] : []));
  if (ids.length) {
    await acesso(c, "crm_leads");
    const res = await c.db
      .from("crm_leads")
      .select("id,title,contact_id")
      .eq("organization_id", c.org)
      .in("id", ids)
      .throwOnError();
    for (const x of res.data) negocios.set(x.id, x);
  }
  const contatos = new Map<string, string>();
  const fichas = linhas.flatMap((x) =>
    [x.contact_id, x.lead_id ? negocios.get(x.lead_id)?.contact_id : null].filter(
      (id): id is string => Boolean(id),
    ),
  );
  if (fichas.length) {
    await acesso(c, "contacts");
    const res = await c.db
      .from("contacts")
      .select("id,name")
      .eq("organization_id", c.org)
      .in("id", fichas)
      .eq("is_personal", false)
      .eq("is_anonymized", false)
      .is("is_merged_into", null)
      .throwOnError();
    for (const x of res.data) if (x.name) contatos.set(x.id, x.name);
  }
  const itens = linhas.flatMap((x) => {
    const negocio = x.lead_id ? negocios.get(x.lead_id) : null;
    if (x.lead_id && !negocio) return [];
    if (x.contact_id && negocio?.contact_id && x.contact_id !== negocio.contact_id) return [];
    const fichaId = x.contact_id ?? negocio?.contact_id ?? null;
    const pessoa = fichaId ? contatos.get(fichaId) : null;
    if (fichaId && !pessoa) return [];
    const nome = equipe.find((m) => m.user_id === x.assigned_to)?.full_name?.trim();
    if (x.assigned_to && !nome) return [];
    const alvo: AlvoTarefa = {
      id: x.id,
      versao: x.updated_at,
      fichaId,
      pessoa: pessoa ?? null,
      negocioId: x.lead_id,
      negocio: negocio?.title ?? null,
      antes: {
        titulo: x.title,
        situacao: x.status,
        prioridade: x.priority,
        prazo: x.due_date ? new Date(x.due_date).toISOString() : null,
        responsavel: x.assigned_to && nome ? { id: x.assigned_to, nome } : null,
      },
    };
    return [{ alvo, serie: Boolean(x.recurrence || x.recurrence_source_id) }];
  });
  return { itens, equipe, mais: data.length > 20 };
}
export async function consultarTarefas(
  c: ContextoPlano,
  filtro: Filtro,
  consultadas: TarefasConsultadas,
) {
  const { itens, mais } = await buscar(c, filtro);
  return {
    escopo:
      "Tarefas comerciais visíveis sem demanda de atendimento. Séries são apenas para consulta.",
    ha_mais: mais,
    tarefas: itens.map(({ alvo, serie }) => {
      const referencia = serie ? null : randomUUID();
      if (referencia) consultadas.set(referencia, alvo);
      return {
        ...alvo.antes,
        responsavel: alvo.antes.responsavel?.nome ?? null,
        pessoa: alvo.pessoa,
        negocio: alvo.negocio,
        serie,
        referencia,
      };
    }),
  };
}
export async function relerTarefa(c: ContextoPlano, id: string) {
  const { itens, equipe } = await buscar(c, { id });
  const { alvo, serie } = unico(
    itens,
    "A tarefa mudou ou está indisponível. Peça uma nova revisão.",
  );
  if (serie) throw new Impedimento("Confira a série pela tela de Tarefas.");
  return { alvo, equipe };
}
