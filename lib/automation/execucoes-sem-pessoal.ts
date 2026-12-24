/**
 * As execuções de automação que o token de integração lê: as de contato pessoal ficam de fora, porque ele
 * é lido só pela pessoa que o marcou (`lib/inbox/pessoal.ts`).
 *
 * O contato vem da coluna `contact_id`. Ela é nula na espera e na execução que não resolveu o contato: aí
 * respondem o negócio e a conversa citados no resultado das ações e no evento que disparou a regra.
 */
import { alvosDoRegistro, alvosPelaMarca, type Alvo } from "@/lib/inbox/contato-e-pessoal";
import { createAdminClient } from "@/lib/supabase/admin";

interface Execucao {
  contact_id?: string | null;
  event_id?: string | null;
  actions_result?: unknown;
}

/** `execucoes` é uma página da lista: os ids dos eventos cabem numa consulta. Lança se a leitura falha. */
export async function semExecucoesDePessoal<T extends Execucao>(organizationId: string, execucoes: T[]): Promise<T[]> {
  const eventos = new Map<string, Alvo[]>();
  const ids = [...new Set(execucoes.flatMap((e) => (!e.contact_id && e.event_id ? [e.event_id] : [])))];
  if (ids.length > 0) {
    const { data, error } = await createAdminClient()
      .from("event_log")
      .select("id, entity_kind, entity_id, payload")
      .eq("organization_id", organizationId)
      .in("id", ids);
    if (error) throw new Error(error.message);
    for (const e of data ?? []) eventos.set(e.id, alvosDoRegistro(e.entity_kind, e.entity_id, e.payload));
  }
  const alvosDe = (execucao: T): Alvo[] => [
    ...alvosDoRegistro("contact", execucao.contact_id, null),
    ...[execucao.actions_result].flat().flatMap((acao) => {
      const detalhe = (acao as { detail?: { alvo?: unknown; alvo_id?: unknown } } | null | undefined)?.detail;
      return alvosDoRegistro(detalhe?.alvo, detalhe?.alvo_id, detalhe);
    }),
    ...(eventos.get(execucao.event_id ?? "") ?? []),
  ];
  const pessoais = await alvosPelaMarca(organizationId, execucoes.flatMap(alvosDe), true);
  return execucoes.filter((execucao) => !alvosDe(execucao).some((alvo) => pessoais.has(alvo)));
}
