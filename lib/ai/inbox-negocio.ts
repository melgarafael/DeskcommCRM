/**
 * O NEGÓCIO de cada aviso da Central (issue #5351).
 *
 * O aviso nem sempre nasce apontando para o negócio: o de etapa nasce com
 * `ref_kind = 'lead'`, o de tarefa vencida com `ref_kind = 'task'` (o id da
 * `crm_tasks`) e o de retorno/espera com `ref_kind = 'conversation'`. Sem
 * traduzir tarefa → `crm_tasks.lead_id` e conversa → contato → negócio, o
 * mesmo cliente parado continuava em três linhas na tela.
 *
 * Aqui a tradução é feita em LOTE (uma consulta por tipo, nunca por aviso) e
 * com o client AUTENTICADO da request: a RLS decide o que existe para quem
 * está lendo. O resultado é só um id de negócio — agrupar continua sendo
 * decisão da tela, e a rota segue devolvendo um item por aviso.
 *
 * Falha fechada: consulta indisponível não esconde aviso nenhum. O item
 * continua na lista, com `negocio_id: null`, e aparece solto.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { logger } from "@/lib/logger";

interface ReferenciaDoAviso {
  ref_kind: string | null;
  ref_id: string | null;
}

/** O aviso com o negócio resolvido; `null` = não é de negócio (ou não deu para provar). */
export type AvisoComNegocio<T> = T & { negocio_id: string | null };

const uuid = z.string().uuid();

function idsPorTipo<T extends ReferenciaDoAviso>(itens: T[], tipo: string): string[] {
  const ids = new Set<string>();
  for (const item of itens) {
    if (item.ref_kind !== tipo || !item.ref_id) continue;
    if (uuid.safeParse(item.ref_id).success) ids.add(item.ref_id);
  }
  return [...ids];
}

/**
 * Traduz a referência de cada aviso no NEGÓCIO (`crm_leads.id`) a que ela
 * pertence. Devolve a mesma lista, na mesma ordem, com `negocio_id` ao lado.
 *
 * Contato com mais de um negócio: vale o mais recente entre os não arquivados.
 * É a única escolha determinística sem inventar regra de negócio — e ela fica
 * escrita aqui para que ninguém precise adivinhar depois.
 */
export async function resolverNegocioDosAvisos<T extends ReferenciaDoAviso>(
  leitor: SupabaseClient,
  organizationId: string,
  itens: T[],
): Promise<Array<AvisoComNegocio<T>>> {
  /** `task:<id>` → negócio da tarefa. */
  const negocioDaTarefa = new Map<string, string>();
  /** `conversation:<id>` → contato da conversa. */
  const contatoDaConversa = new Map<string, string>();
  /** contato → negócio mais recente. */
  const negocioDoContato = new Map<string, string>();

  const tarefas = idsPorTipo(itens, "task");
  const conversas = idsPorTipo(itens, "conversation");
  const contatos = idsPorTipo(itens, "contact");

  try {
    if (tarefas.length > 0) {
      const { data, error } = await leitor
        .from("crm_tasks")
        .select("id, lead_id")
        .eq("organization_id", organizationId)
        .in("id", tarefas);
      if (error) throw new Error("consulta_indisponivel");
      const leads = new Set<string>();
      for (const tarefa of (data ?? []) as unknown as Array<{ id: string; lead_id: string | null }>) {
        if (!tarefa.lead_id || !uuid.safeParse(tarefa.lead_id).success) continue;
        negocioDaTarefa.set(`task:${tarefa.id}`, tarefa.lead_id);
        leads.add(tarefa.lead_id);
      }
      // A FK não prova organização nem que o negócio ainda existe: um segundo
      // lote confirma o negócio antes de juntar avisos nele. Sem isso, um lead
      // arquivado continuaria unindo avisos de quem não o alcança.
      if (leads.size > 0) {
        const { data: visiveis, error: erroLeads } = await leitor
          .from("crm_leads")
          .select("id")
          .eq("organization_id", organizationId)
          .in("id", [...leads])
          .is("archived_at", null);
        if (erroLeads) throw new Error("consulta_indisponivel");
        const permitidos = new Set(((visiveis ?? []) as unknown as Array<{ id: string }>).map((l) => l.id));
        for (const [chave, lead] of negocioDaTarefa) if (!permitidos.has(lead)) negocioDaTarefa.delete(chave);
      }
    }

    if (conversas.length > 0) {
      const { data, error } = await leitor
        .from("conversations")
        .select("id, contact_id")
        .eq("organization_id", organizationId)
        .in("id", conversas);
      if (error) throw new Error("consulta_indisponivel");
      for (const conversa of (data ?? []) as unknown as Array<{ id: string; contact_id: string | null }>) {
        if (!conversa.contact_id || !uuid.safeParse(conversa.contact_id).success) continue;
        contatoDaConversa.set(`conversation:${conversa.id}`, conversa.contact_id);
      }
    }

    const todosOsContatos = [...new Set([...contatos, ...contatoDaConversa.values()])];
    if (todosOsContatos.length > 0) {
      const { data, error } = await leitor
        .from("crm_leads")
        .select("id, contact_id")
        .eq("organization_id", organizationId)
        .in("contact_id", todosOsContatos)
        .is("archived_at", null)
        .order("created_at", { ascending: false });
      if (error) throw new Error("consulta_indisponivel");
      for (const lead of (data ?? []) as unknown as Array<{ id: string; contact_id: string | null }>) {
        // Mais recente primeiro: o primeiro de cada contato é o que vale.
        if (lead.contact_id && !negocioDoContato.has(lead.contact_id)) negocioDoContato.set(lead.contact_id, lead.id);
      }
    }
  } catch {
    // Só catálogo fechado e contagem: nem UUID, nem título, nem payload.
    logger.warn("[inbox] negócio do aviso indisponível", {
      itens: itens.length,
      tarefas: tarefas.length,
      conversas: conversas.length,
    });
  }

  return itens.map((item) => {
    const ref = item.ref_id && uuid.safeParse(item.ref_id).success ? item.ref_id : null;
    let negocio: string | null = null;
    if (ref) {
      if (item.ref_kind === "lead") negocio = ref;
      else if (item.ref_kind === "task") negocio = negocioDaTarefa.get(`task:${ref}`) ?? null;
      else if (item.ref_kind === "conversation") {
        const contato = contatoDaConversa.get(`conversation:${ref}`);
        negocio = contato ? (negocioDoContato.get(contato) ?? null) : null;
      } else if (item.ref_kind === "contact") negocio = negocioDoContato.get(ref) ?? null;
    }
    return { ...item, negocio_id: negocio };
  });
}
