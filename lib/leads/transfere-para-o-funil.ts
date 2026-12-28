import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import {
  camposComAnexo,
  recusaDeCamposObrigatorios,
  settingsDoFunil,
  validaCamposExigidos,
} from "@/lib/leads/campos-exigidos";
import {
  escolheEtapaDeDestino,
  recusaTrocaDeFunil,
  type EtapaDoFunil,
  type OrigemParaClonar,
} from "@/lib/leads/clonar-para-funil";
import { criarCloneNoFunil, reporAnexosNaCopiaExistente } from "@/lib/leads/clone-com-anexos";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { motivoDaPerdaDaOrigem } from "@/lib/leads/motivo-da-perda";

/**
 * As colunas que o clone precisa copiar da origem.
 *
 * O `Record` sobre `keyof OrigemParaClonar` é a trava: campo novo no tipo que a
 * cópia lê, sem a coluna aqui, não compila. A cópia usa `?? null`, então coluna
 * esquecida chegava ao negócio novo como `null`, sem erro (foi assim que a
 * mensalidade se perdeu).
 */
const COLUNAS_DO_CLONE: Record<keyof OrigemParaClonar, true> = {
  id: true,
  pipeline_id: true,
  status: true,
  title: true,
  description: true,
  contact_id: true,
  value_cents: true,
  recurring_value_cents: true,
  recurring_period: true,
  recurring_months: true,
  currency: true,
  owner_user_id: true,
  owner_agent_id: true,
  expected_close_date: true,
  tags: true,
  source: true,
  custom_fields: true,
  source_metadata: true,
  billing_to: true,
  billing_company_name: true,
  billing_tax_id: true,
  billing_address: true,
  billing_address_same_as_delivery: true,
};

export const COLUNAS_DA_ORIGEM = Object.keys(COLUNAS_DO_CLONE).join(", ");

/** A linha COMPLETA do negócio de origem, como a automação a lê. */
export type OrigemDaTransferencia = OrigemParaClonar;

/**
 * Clona o negócio no funil de destino e encerra a origem — a ÚNICA forma de
 * trocar de funil do sistema (automação e roteador de intenção, #2155).
 *
 * Mesma ordem da rota do clone, e pelas mesmas razões: o funil de destino
 * confere a etapa, a origem confere se tem onde fechar (sem isso o clone
 * nasceria com a origem aberta — o defeito de novo, agora em dobro) e só então
 * o clone é criado e a origem encerrada como PERDIDA com o motivo da
 * transferência. A exigência de campos da etapa de perda da ORIGEM pergunta
 * ANTES do clone (#2303): `encerraDemanda` faria a mesma pergunta, mas já com
 * o clone gravado — dois abertos.
 *
 * O motivo é o canônico `moved_to_another_pipeline`, que não é
 * perda comercial: `fn_attendant_metrics` o exclui (migration 0266).
 *
 * `razaoNaTimeline` diz QUEM levou o card — a automação ou o roteador de
 * intenção —, porque é a única pista que o operador tem ao ler a linha do tempo.
 *
 * Devolve o erro em vez de lançar (uma exceção: a régua de campos obrigatórios,
 * que LANÇA o MESMO 422 `required_fields_missing` de `createLeadHandler`, para
 * os dois chamadores continuarem tratando exatamente o mesmo código): quem
 * chama transforma isso no `status: "failed"` da execução, que é o que a aba
 * Atividade mostra ao operador.
 */
export async function transfereParaOFunil(
  admin: SupabaseClient,
  organizationId: string,
  handlerCtx: HandlerCtx,
  origem: OrigemParaClonar,
  pipelineId: string,
  stageId: string | null,
  razaoNaTimeline: string,
): Promise<
  | { ok: true; clone: Record<string, unknown>; anexos: { copiados: number; falhas: number } }
  | { ok: false; error: string }
> {
  const recusa = recusaTrocaDeFunil(origem, pipelineId);
  if (recusa) return { ok: false, error: recusa.code };

  const { data: etapas, error: etapasErr } = await admin
    .from("crm_stages")
    .select("id, pipeline_id, position, is_won, is_lost, is_archived")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .order("position", { ascending: true });
  if (etapasErr) return { ok: false, error: etapasErr.message };

  const destino = escolheEtapaDeDestino((etapas ?? []) as EtapaDoFunil[], stageId);
  if (!destino.ok) return { ok: false, error: destino.code };

  const { data: etapaDePerda, error: perdaErr } = await admin
    .from("crm_stages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", origem.pipeline_id)
    .eq("is_lost", true)
    .eq("is_archived", false)
    .limit(1)
    .maybeSingle();
  if (perdaErr) return { ok: false, error: perdaErr.message };
  if (!etapaDePerda) return { ok: false, error: "origem_sem_etapa_de_perda" };

  // ── A RÉGUA DE CAMPOS DA ETAPA DE PERDA DA ORIGEM, ANTES DA PRIMEIRA ESCRITA ──
  //
  // `encerraDemanda` faz esta mesma pergunta — com a MESMA função
  // (`validaCamposExigidos`) —, mas lá dentro ela só roda DEPOIS do clone já
  // gravado: a troca de funil são duas escritas sem transação entre elas. Quando
  // a etapa de perda da ORIGEM tem `obrigatorio_em` (por `ao_perder` ou por
  // etapa) com um campo que o negócio não tem, o `required_fields_missing`
  // nascia tarde e o cliente ficava com DOIS negócios abertos, um em cada funil
  // (#2303) — a recusa dizendo "nada mudou" com o clone já no destino.
  //
  // Aqui a pergunta custa uma leitura e não deixa meio-estado nenhum: se
  // recusar, o clone ainda não existe. Mesmo veredito de lá, byte a byte —
  // settings do funil da ORIGEM (fail-open: `null` = nada exigido) e destino =
  // a etapa de perda que a busca acima acabou de achar, com `desfecho: "lost"`.
  // O atalho "já estava perdido" de `encerraDemanda` (que devolve `jaEstava`
  // sem validar) não é alcançável por aqui: `recusaTrocaDeFunil` lá em cima já
  // recusou origem que não está `open`.
  //
  // A recusa é o MESMO 422 `required_fields_missing` com `details.faltando` que
  // os dois chamadores já tratam — a automação vira `status: "failed"` na aba
  // Atividade e o roteador de intenção (#2297) abre o aviso na Central apontando
  // para o negócio de origem, que continua aberto.
  const settingsDaOrigem = await settingsDoFunil(admin, origem.pipeline_id, organizationId);
  const vereditoDaOrigem = validaCamposExigidos({
    lead: origem as unknown as Record<string, unknown>,
    settingsDoFunil: settingsDaOrigem,
    camposComAnexo: await camposComAnexo(admin, settingsDaOrigem, organizationId, origem.id),
    destino: { stageId: etapaDePerda.id, desfecho: "lost" },
    motivoDeGanho: null,
  });
  if (vereditoDaOrigem.faltando.length > 0) {
    const recusaDaOrigem = recusaDeCamposObrigatorios(
      vereditoDaOrigem.faltando,
      handlerCtx.idioma,
    );
    throw new ApiError(
      422,
      recusaDaOrigem.codigo,
      { faltando: vereditoDaOrigem.faltando },
      handlerCtx.requestId,
      recusaDaOrigem.mensagem,
    );
  }

  // O card novo nasce COM os anexos da origem (#4544): `criarCloneNoFunil` é o
  // passo único dos três caminhos de troca de funil — criar o clone e copiar o
  // que estava pendurado nele, nesta ordem.
  //
  // Se a cópia aberta deste negócio já está no destino (uma execução anterior
  // que não chegou a encerrar a origem, ou outra que correu junto), o índice
  // único devolve ESSA cópia e a transferência termina sobre ela (#5281) — o
  // mesmo que `fn_levar_negocio_para_funil` faz com quem repete a rota.
  const criacao = await criarCloneNoFunil(admin, handlerCtx, origem, destino.etapa);
  const { clone } = criacao;
  const reposicao = criacao.reaproveitada
    ? await reporAnexosNaCopiaExistente(admin, organizationId, origem, clone)
    : null;
  const anexos = reposicao
    ? { copiados: reposicao.copiados, falhas: reposicao.falhas }
    : criacao.anexos;

  await encerraDemanda(admin, handlerCtx, {
    leadId: origem.id,
    desfecho: "lost",
    motivo: motivoDaPerdaDaOrigem(null),
    razaoNaTimeline,
    payloadNaTimeline: { to_pipeline_id: pipelineId, to_lead_id: clone.id },
  });

  return { ok: true, clone: clone as unknown as Record<string, unknown>, anexos };
}
