/**
 * FUNIS, MATERIAIS E FLUXOS QUE AS VERSÕES DA TELA CITAM E A LISTA VIVA NÃO TRAZ.
 *
 * A página lê os funis e o acervo VIVOS (`is_archived = false`,
 * `is_active = true`). Um item arquivado que uma versão cita volta por aqui, por
 * dois motivos:
 *
 *  - o EDITOR (#774 materiais, #6594 funis): o arquivado marcado na versão
 *    vigente precisa da caixinha para ser desmarcado, senão salvar recusa ("um
 *    dos materiais marcados não existe mais, ou foi arquivado") e não há onde
 *    desmarcar. `FunisDoAgente` e `BasesDoAgente` só desenham o arquivado
 *    MARCADO, então trazer outros não muda o que o editor mostra;
 *  - a CAIXA DE PUBLICAR: ela compara a publicada com o rascunho e nomeia o que
 *    saiu. Desmarcar o arquivado é justamente o que o editor pede, e quando esta
 *    busca olhava só a versão vigente o arquivado desmarcado saía do mapa de
 *    nomes: a caixa mostrava `Funis: − <uuid>` (prova pela tela do #6968).
 *
 * Por isso entram os ids das TRÊS versões que a tela mostra. Os fluxos de
 * follow-up não têm lista viva na página: entram todos os citados.
 *
 * Toda leitura filtra a empresa: o id dentro da versão é só texto, e o nome de um
 * item de outra empresa nunca pode aparecer nesta tela. O que não volta de jeito
 * nenhum foi apagado; a caixa diz "item que não existe mais". Se uma leitura
 * FALHAR, `leituraFalhou` avisa e a caixa mostra o id: dizer "não existe mais"
 * de quem só não foi lido seria afirmar algo falso.
 *
 * Só vai ao banco quando FALTA algum id: no caminho comum (nada arquivado citado,
 * nenhum fluxo) não há ida extra.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import type { FunilDaResposta } from "@/hooks/pipelines/usePipelines";
import type { LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";

import type { MaterialDoAcervo } from "./_components/BasesDoAgente";

type VersaoDaTela = Pick<LinhaDaVersao, "pipeline_ids" | "knowledge_source_ids" | "followup"> | null;

export interface ItensCitados {
  funis: FunilDaResposta[];
  materiais: MaterialDoAcervo[];
  fluxos: Array<{ id: string; name: string }>;
  /** Alguma das leituras falhou: o que não voltou pode existir. */
  leituraFalhou: boolean;
}

/** Os ids que alguma versão cita num campo, menos os que a lista viva já traz. */
function idsQueFaltam(
  versoes: VersaoDaTela[],
  ler: (versao: NonNullable<VersaoDaTela>) => unknown,
  vivos: ReadonlyArray<{ id: string }> = [],
): string[] {
  const ids = new Set<string>();
  for (const versao of versoes) {
    const lista = versao ? ler(versao) : null;
    if (!Array.isArray(lista)) continue;
    for (const id of lista) if (typeof id === "string") ids.add(id);
  }
  for (const { id } of vivos) ids.delete(id);
  return [...ids];
}

export async function itensCitadosForaDaListaViva(
  supabase: SupabaseClient,
  organizationId: string,
  versoes: { vigente: VersaoDaTela; rascunho: VersaoDaTela; publicada: VersaoDaTela },
  vivos: { funis: ReadonlyArray<{ id: string }>; materiais: ReadonlyArray<{ id: string }> },
): Promise<ItensCitados> {
  const daTela = [versoes.vigente, versoes.rascunho, versoes.publicada];
  const funis = idsQueFaltam(daTela, (v) => v.pipeline_ids, vivos.funis);
  const materiais = idsQueFaltam(daTela, (v) => v.knowledge_source_ids, vivos.materiais);
  const fluxos = idsQueFaltam(
    daTela,
    (v) => (v.followup as { flow_pointer_ids?: unknown } | null)?.flow_pointer_ids,
  );

  const [funisRes, materiaisRes, fluxosRes] = await Promise.all([
    funis.length
      ? supabase
          .from("crm_pipelines")
          .select("id, name, slug, description, position, is_default")
          .eq("organization_id", organizationId)
          .in("id", funis)
      : null,
    materiais.length
      ? supabase
          .from("ai_knowledge_sources")
          .select("id, name, source_type, chunks_count, last_index_status, is_active")
          .eq("organization_id", organizationId)
          .in("id", materiais)
      : null,
    fluxos.length
      ? supabase
          .from("followup_flow_pointers")
          .select("id, name")
          .eq("organization_id", organizationId)
          .in("id", fluxos)
      : null,
  ]);

  const erros = [funisRes?.error, materiaisRes?.error, fluxosRes?.error].filter(Boolean);
  if (erros.length) {
    logger.warn("[ai/agents] não consegui ler os itens citados pelas versões — a caixa de publicar mostra o id", {
      organization_id: organizationId,
      erros: erros.map((e) => e?.message),
    });
  }

  return {
    leituraFalhou: erros.length > 0,
    funis: (funisRes?.data ?? []) as unknown as FunilDaResposta[],
    materiais: (materiaisRes?.data ?? []) as unknown as MaterialDoAcervo[],
    fluxos: (fluxosRes?.data ?? []) as Array<{ id: string; name: string }>,
  };
}
