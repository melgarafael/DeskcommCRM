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
 * Quando o contato excluído era o ÚLTIMO da pessoa e quem o excluiu leva a pessoa
 * junto (ver "Quem apaga"), a pessoa sai junto (os vínculos caem em cascata).
 * Contato já fundido em outro (`is_merged_into`) não
 * conta como "contato da pessoa". Pessoa que NUNCA teve contato (cadastrada só
 * com o nome) não passa por aqui: a regra só roda a partir da exclusão de um
 * contato que apontava para ela.
 *
 * ─── Quem apaga ─────────────────────────────────────────────────────────────
 *
 * Excluir pessoa é do gerente e do administrador (policy `people_delete`, doc
 * 353); o atendente cria pessoa e vínculo, mas não apaga. A limpeza segue essa
 * MESMA regra: pergunta ao banco, pela função que a policy usa
 * (`fn_role_at_least`), o papel de quem está agindo, com o cliente da SESSÃO.
 *
 *   - Gerente e administrador: a pessoa sai pela sessão deles (a RLS deixa).
 *   - Atendente: a pessoa fica, SALVO quando a empresa ligou a opção
 *     "Atendente pode remover a pessoa que ficou sem contato"
 *     (`settings.crm.atendente_remove_pessoa_sem_contato`, desligada de
 *     fábrica; doc 544, opção B2). Ligada, a pessoa sai pelo cliente de
 *     serviço, porque a RLS não deixa o atendente apagar pessoa: a contagem e
 *     a exclusão filtram a organização da sessão e a pessoa do contato que
 *     acabou de sair. ⚠️ Isto NÃO restringe o poder ao "caso legítimo": o
 *     atendente também vincula e desvincula contatos, e nada nos dados
 *     distingue a pessoa que ficou sem contato por acaso da que foi esvaziada
 *     de propósito. Ligada, a opção dá ao atendente, na prática, o poder de
 *     excluir pessoas da organização, e o texto dela na tela diz isso com
 *     essas letras; cada exclusão vai para a auditoria (`people.deleted` com
 *     `pela_opcao_da_empresa`). Não acrescente aqui uma guarda que pareça
 *     fechar isso sem fechar. A contagem desse caminho também é de serviço: com
 *     "Só os seus" e a opção de esconder os contatos de outros vendedores, a
 *     sessão do atendente não enxerga o contato do colega, e contar pela
 *     sessão apagaria a pessoa que ainda tem contato.
 *   - Visualizador, sessão sem identidade (cliente de serviço, token de
 *     integração): a pessoa fica.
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
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { atendenteRemovePessoaSemContatoLigado } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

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

/** O papel de quem está agindo é pelo menos `minimo`? Erro responde `false`. */
async function papelNoMinimo(db: SB, organizationId: string, minimo: "agent" | "manager"): Promise<boolean> {
  const { data, error } = await db.rpc("fn_role_at_least", { p_org: organizationId, p_min: minimo });
  return !error && data === true;
}

/**
 * A empresa ligou "Atendente pode remover a pessoa que ficou sem contato", e o
 * módulo Empresas e pessoas está ligado para ela? Erro, ou o módulo desligado,
 * é "não": com o módulo desligado o cartão da opção fica escondido, e a opção
 * não pode continuar valendo sozinha.
 */
async function opcaoDoAtendenteLigada(servico: SB, organizationId: string): Promise<boolean> {
  const { data, error } = await servico
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  if (error || !atendenteRemovePessoaSemContatoLigado(data?.settings)) return false;
  try {
    return await moduloLigado(servico, "crm_b2b", organizationId);
  } catch {
    return false;
  }
}

/** Quem leva a pessoa junto e com que cliente; `null` quando a pessoa fica. */
interface QuemApaga {
  db: SB;
  /** `true` quando é o atendente, pela opção da empresa (vai para a auditoria). */
  pelaOpcaoDaEmpresa: boolean;
}

/**
 * Quem está agindo leva a pessoa junto? Gerente e administrador pela própria
 * sessão; atendente só com a opção da empresa ligada, pelo cliente de serviço.
 * As perguntas de papel vão à MESMA função das policies, com a identidade da
 * sessão de `db`. Qualquer erro responde `null` ("não sei" não apaga nem avisa).
 */
async function quemApagaAPessoa(db: SB, organizationId: string): Promise<QuemApaga | null> {
  if (await papelNoMinimo(db, organizationId, "manager")) return { db, pelaOpcaoDaEmpresa: false };
  if (!(await papelNoMinimo(db, organizationId, "agent"))) return null;
  const servico = createAdminClient();
  if (!(await opcaoDoAtendenteLigada(servico, organizationId))) return null;
  return { db: servico, pelaOpcaoDaEmpresa: true };
}

/**
 * Antes de apagar: a pessoa sairia junto? Alimenta o aviso do diálogo "Excluir
 * contato?". Responde `false` para contato sem pessoa, para quem não pode
 * excluir pessoa (com ele a pessoa fica) e quando a contagem falha (a tela só
 * avisa do que tem certeza). A régua é a mesma da exclusão (`quemApagaAPessoa`).
 */
export async function pessoaSairiaJunto(
  db: SB,
  organizationId: string,
  personId: string | null | undefined,
  contactId: string,
): Promise<boolean> {
  if (!personId) return false;
  const quem = await quemApagaAPessoa(db, organizationId);
  if (!quem) return false;
  const restantes = await contarContatosDaPessoa(quem.db, organizationId, personId, contactId);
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
 * Depois de apagar o contato: se a pessoa ficou sem nenhum e quem agiu leva a
 * pessoa junto (`quemApagaAPessoa`), apaga a pessoa. `db` é o cliente da SESSÃO
 * de quem excluiu o contato. Devolve `true` só quando a pessoa foi de fato removida.
 */
export async function apagarPessoaSeFicouVazia(
  db: SB,
  entrada: ApagarPessoaVaziaEntrada,
): Promise<boolean> {
  const { organizationId, personId, contactId } = entrada;
  try {
    const quem = await quemApagaAPessoa(db, organizationId);
    if (!quem) return false;
    const restantes = await contarContatosDaPessoa(quem.db, organizationId, personId);
    if (restantes === null || restantes > 0) return false;

    const { data, error } = await quem.db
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
      // A exclusão pela opção da empresa passa por cima da RLS, com o cliente
      // de serviço. A auditoria marca isso, como o restante do repositório.
      bypassedRls: quem.pelaOpcaoDaEmpresa,
      metadata: {
        ...(entrada.metadataActor ?? {}),
        motivo: "ultimo_contato_excluido",
        contact_id: contactId,
        ...(quem.pelaOpcaoDaEmpresa ? { pela_opcao_da_empresa: true } : {}),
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
