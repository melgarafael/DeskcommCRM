/**
 * As execuções de automação que o token de integração lê: as de contato pessoal ficam de fora, porque ele
 * é lido só pela pessoa que o marcou (`lib/inbox/pessoal.ts`). O resultado das ações traz o texto enviado:
 * ele só sai quando a execução tem contato e tudo que ela cita existe e é comum. Sem isso não dá para saber
 * de quem é, e a linha vem com `actions_result` e `error` nulos.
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
  error?: string | null;
}

/** Chaves em que `create_or_move_lead` guarda o id do negócio. */
const NEGOCIOS_NO_DETALHE = ["moved", "created", "transferido", "origem", "ja_na_etapa", "criado", "ja_existia"];

/** `execucoes` é uma página da lista: os ids dos eventos cabem numa consulta. Lança se a leitura falha. */
export async function semExecucoesDePessoal<T extends Execucao>(
  organizationId: string,
  execucoes: T[],
): Promise<Array<T | (Omit<T, "actions_result" | "error"> & { actions_result: null; error: null })>> {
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
      const detalhe = (acao as { detail?: Record<string, unknown> } | null | undefined)?.detail;
      return [
        ...alvosDoRegistro(detalhe?.alvo, detalhe?.alvo_id, detalhe),
        ...NEGOCIOS_NO_DETALHE.flatMap((chave) => alvosDoRegistro("crm_leads", detalhe?.[chave], null)),
      ];
    }),
    ...(eventos.get(execucao.event_id ?? "") ?? []),
  ];
  const citados = execucoes.flatMap(alvosDe);
  const pessoais = await alvosPelaMarca(organizationId, citados, true);
  const comuns = await alvosPelaMarca(organizationId, citados, false);
  return execucoes.flatMap((execucao) => {
    const alvos = alvosDe(execucao);
    if (alvos.some((alvo) => pessoais.has(alvo))) return [];
    const identificada = alvos.some((alvo) => alvo.startsWith("contacts:")) && alvos.every((alvo) => comuns.has(alvo));
    return [identificada ? execucao : { ...execucao, actions_result: null, error: null }];
  });
}
