/**
 * A pessoa que ficou SEM CONTATO quando o último contato dela foi excluído.
 *
 * ─── Por que existe ─────────────────────────────────────────────────────────
 *
 * `contacts.person_id` aponta para a pessoa com `ON DELETE SET NULL`, e a
 * função `fn_apagar_contato_com_historico` apaga só mensagens, conversas e o
 * contato. Excluir o ÚLTIMO contato de uma pessoa deixava a pessoa e os vínculos
 * dela com as empresas (`company_people`) na base, sem nenhum telefone, e-mail
 * ou conversa: uma ficha que ninguém abre pelo atendimento e que ainda barrava
 * "Excluir empresa" (409 pelo vínculo que sobrou).
 *
 * ─── A regra ────────────────────────────────────────────────────────────────
 *
 * Quando o contato excluído era o ÚLTIMO da pessoa e quem o excluiu PODE excluir
 * pessoa, a pessoa sai junto (os vínculos caem em cascata). Contato já fundido em outro (`is_merged_into`) não
 * conta como "contato da pessoa". Pessoa que NUNCA teve contato (cadastrada só
 * com o nome) não passa por aqui: a regra só roda a partir da exclusão de um
 * contato que apontava para ela.
 *
 * ─── Quem apaga ─────────────────────────────────────────────────────────────
 *
 * Excluir pessoa é do gerente e do administrador (policy `people_delete`); o
 * atendente cria pessoa e vínculo, mas não apaga. A limpeza segue essa MESMA
 * regra: pergunta ao banco, pela função que a policy usa
 * (`fn_role_at_least(org, 'manager')`), se quem está agindo pode excluir pessoa,
 * e roda com o cliente da SESSÃO de quem age, nunca com o cliente de serviço.
 * Quando o atendente exclui o último contato, o contato sai e a pessoa fica;
 * quem a remove é o gerente, pelo botão "Excluir pessoa" da ficha. Sessão sem
 * identidade (cliente de serviço, token de integração) recebe "não pode".
 *
 * Melhor esforço: a falha aqui não desfaz a exclusão do contato, que já foi
 * confirmada; ela só deixa um aviso no log (ids, nada de nome ou e-mail) e a
 * pessoa continua onde estava.
 *
 * A anonimização por LGPD (migration 0449) NÃO passa por aqui: ela mantém a
 * pessoa e o vínculo de propósito, porque o telefone pode ser compartilhado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

type SB = SupabaseClient;

/**
 * Quantos contatos a pessoa tem, sem contar os fundidos em outro e, se vier,
 * sem contar `exceto` (o contato que está para sair). `null` quando a contagem
 * falha: quem chama trata como "não sei" e NÃO apaga.
 */
export async function contarContatosDaPessoa(
  db: SB,
  organizationId: string,
  personId: string,
  exceto?: string,
): Promise<number | null> {
  let consulta = db
    .from("contacts")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId)
    .eq("person_id", personId)
    .is("is_merged_into", null);
  if (exceto) consulta = consulta.neq("id", exceto);
  const { count, error } = await consulta;
  if (error) return null;
  return count ?? 0;
}

/**
 * Quem está agindo pode excluir pessoa? A pergunta vai à MESMA função da policy
 * `people_delete`, com a identidade da sessão de `db`: uma régua só, a do
 * banco. Erro na consulta responde `false` ("não sei" não apaga nem avisa).
 */
export async function podeExcluirPessoa(db: SB, organizationId: string): Promise<boolean> {
  const { data, error } = await db.rpc("fn_role_at_least", {
    p_org: organizationId,
    p_min: "manager",
  });
  return !error && data === true;
}

/**
 * Antes de apagar: a pessoa sairia junto? Alimenta o aviso do diálogo "Excluir
 * contato?". Responde `false` para contato sem pessoa, para quem não pode
 * excluir pessoa (com ele a pessoa fica) e quando a contagem falha (a tela só
 * avisa do que tem certeza).
 */
export async function pessoaSairiaJunto(
  db: SB,
  organizationId: string,
  personId: string | null | undefined,
  contactId: string,
): Promise<boolean> {
  if (!personId) return false;
  if (!(await podeExcluirPessoa(db, organizationId))) return false;
  const restantes = await contarContatosDaPessoa(db, organizationId, personId, contactId);
  return restantes === 0;
}

export interface ApagarPessoaVaziaEntrada {
  organizationId: string;
  personId: string;
  /** O contato que acabou de ser excluído (vai para a auditoria). */
  contactId: string;
  actorUserId: string | null;
  /** Identificação extra de quem agiu (token de integração, por exemplo). */
  metadataActor?: Record<string, unknown>;
  requestId: string;
}

/**
 * Depois de apagar o contato: se a pessoa ficou sem nenhum e quem agiu pode
 * excluir pessoa, apaga a pessoa. `db` é o cliente da SESSÃO de quem excluiu o
 * contato. Devolve `true` só quando a pessoa foi de fato removida.
 */
export async function apagarPessoaSeFicouVazia(
  db: SB,
  entrada: ApagarPessoaVaziaEntrada,
): Promise<boolean> {
  const { organizationId, personId, contactId } = entrada;
  try {
    if (!(await podeExcluirPessoa(db, organizationId))) return false;
    const restantes = await contarContatosDaPessoa(db, organizationId, personId);
    if (restantes === null || restantes > 0) return false;

    const { data, error } = await db
      .from("people")
      .delete()
      .eq("organization_id", organizationId)
      .eq("id", personId)
      .select("id")
      .maybeSingle();
    if (error) {
      logger.warn("people.delete_empty_failed", {
        organization_id: organizationId,
        person_id: personId,
        request_id: entrada.requestId,
        code: error.code,
      });
      return false;
    }
    if (!data) return false;

    await audit({
      action: "people.deleted",
      actorUserId: entrada.actorUserId,
      organizationId,
      resourceType: "people",
      resourceId: personId,
      requestId: entrada.requestId,
      metadata: {
        ...(entrada.metadataActor ?? {}),
        motivo: "ultimo_contato_excluido",
        contact_id: contactId,
      },
    });
    return true;
  } catch (e) {
    logger.warn("people.delete_empty_failed", {
      organization_id: organizationId,
      person_id: personId,
      request_id: entrada.requestId,
      error: e instanceof Error ? e.message : String(e),
    });
    return false;
  }
}
