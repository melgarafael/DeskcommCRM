/**
 * #5296 (saída 2) — ACRESCENTAR as etiquetas da planilha a quem JÁ existe.
 *
 * A importação por CSV nasceu só como porta de ENTRADA: contato que já estava na
 * base era contado como duplicado e pulado. Quem tem a base organizada fora do
 * CRM (WhatsApp Business, outra ferramenta) precisava reetiquetar à mão, contato
 * por contato, o que inviabiliza planilhas grandes. A opção explícita da tela
 * liga esta função: o contato NÃO é recriado e NÃO tem as etiquetas trocadas —
 * as da planilha SOMAM às que ele já tinha.
 *
 * ─── A regra da união é a MESMA do lote da tela ────────────────────────────
 *
 * `BarraDeContatosEmLote` › "Adicionar etiqueta" passa por
 * `/api/v1/contacts/bulk`, que lê as tags do contato, faz a união com
 * `normalizarTags` e grava a lista nova. Aqui não há uma segunda regra de
 * normalização: a mesma função de `lib/contacts/tag-normalizada` monta o
 * conjunto, e o teto de 20 é o mesmo da coluna `tags` da planilha (issue
 * #1224). A diferença é só o transporte — a importação já tem o client da
 * sessão e não faz uma subchamada HTTP por linha.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O teto de marcadores por contato. É o mesmo da importação (`csv.ts`) e o
 * mesmo que a ficha aplica; não é um número novo desta feature.
 */
export const TETO_DE_ETIQUETAS_DO_CONTATO = 20;

export interface UniaoDeEtiquetas {
  /** A lista que vai para a coluna `tags`, com as antigas PRESERVADAS. */
  uniao: string[];
  /** Só as que ainda não estavam no contato — é o que vira evento. */
  adicionadas: string[];
}

/**
 * União de etiquetas preservando as existentes.
 *
 * A ordem importa: as do contato vêm PRIMEIRO, então o teto nunca come a
 * etiqueta de quem já estava marcado — ele só limita o quanto a planilha
 * acrescenta. Contato que já está no teto não ganha nada (e não perde nada).
 *
 * Função pura de propósito: é a parte que o teste de unidade prende sem banco.
 */
export function uniaoDeEtiquetas(
  existentes: readonly string[],
  novas: readonly string[],
): UniaoDeEtiquetas {
  const atuais = normalizarTags(existentes);
  const jaTem = new Set(atuais);
  const espaco = Math.max(0, TETO_DE_ETIQUETAS_DO_CONTATO - atuais.length);
  const adicionadas = normalizarTags(novas)
    .filter((tag) => !jaTem.has(tag))
    .slice(0, espaco);
  return { uniao: [...atuais, ...adicionadas], adicionadas };
}

export type ResultadoDeAcrescentar =
  | { tipo: "acrescentado"; adicionadas: number }
  | { tipo: "sem_novidade" }
  | { tipo: "falhou"; motivo: string };

/**
 * Grava a união no contato existente e anuncia `contact.tag_added` só quando há
 * etiqueta NOVA — o mesmo critério de `lib/automation/actions/add-tag.ts` e o
 * mesmo payload de `marcarEtiquetasDaCampanha` (`service_origin: null`: a
 * importação não roda dentro de uma automação, então não há evento raiz a
 * registrar e inventar um quebraria o contrato do evento).
 *
 * O UPDATE é filtrado por `organization_id` — a mesma coluna que a sessão usa
 * em todas as leituras da rota. Um id de outra organização não é alcançável
 * nem se chegar aqui por engano; o PostgREST simplesmente não encontra a linha.
 */
export async function acrescentarEtiquetasAoContato(
  supabase: SupabaseClient,
  args: {
    organizationId: string;
    contatoId: string;
    tagsAtuais: readonly string[];
    etiquetas: readonly string[];
    requestId: string;
  },
): Promise<ResultadoDeAcrescentar> {
  const { uniao, adicionadas } = uniaoDeEtiquetas(args.tagsAtuais, args.etiquetas);
  if (adicionadas.length === 0) return { tipo: "sem_novidade" };

  const { data: gravados, error: erroDoUpdate } = await supabase
    .from("contacts")
    .update({ tags: uniao })
    .eq("organization_id", args.organizationId)
    .eq("id", args.contatoId)
    .is("is_merged_into", null)
    // A gravação repete a condição da leitura: ficha anonimizada não ganha etiqueta.
    .eq("is_anonymized", false)
    .select("id");
  if (erroDoUpdate) return { tipo: "falhou", motivo: erroDoUpdate.message };
  // Ficha que sumiu (mesclada ou anonimizada entre a leitura e a gravação) não é
  // gravada: sem linha tocada, não há etiqueta nova para anunciar.
  if (!gravados || gravados.length === 0) return { tipo: "sem_novidade" };

  // O evento sai pelo client de SERVIÇO, como no PATCH da ficha
  // (`contacts/_handler.ts`) e em `marcarEtiquetasDaCampanha`: o `emit_event`
  // recusa a chave `service_origin` — mesmo nula — de quem tem `auth.uid()`
  // (`reserved_service_origin`), e pela sessão o evento nunca chegava ao
  // `event_log` nem às automações. A org é a da sessão (`authz`), nunca do arquivo.
  await createAdminClient()
    .rpc("emit_event", {
      p_event_type: "contact.tag_added",
      p_entity_kind: "contact",
      p_entity_id: args.contatoId,
      p_payload: { added_tags: adicionadas, tags: uniao, service_origin: null },
      p_metadata: { request_id: args.requestId, caused_by_rule: null },
      p_organization_id: args.organizationId,
    })
    .then(({ error }) => {
      if (error) console.error("[contacts.import] emit_event tag_added failed", error.message);
    });

  return { tipo: "acrescentado", adicionadas: adicionadas.length };
}
