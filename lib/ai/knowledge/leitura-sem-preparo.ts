/**
 * O QUE A LEITURA DIRETA ABRE SEM O MATERIAL TER SIDO PREPARADO (#7022).
 *
 * É a pergunta que a tela do agente faz antes de dizer "o agente não vai achar
 * nada nele". A resposta acompanha os passos 1 e 2 de `lerMaterial`
 * (`./conteudo-do-material`): FAQ com pares, ou arquivo guardado na pasta da
 * organização. O passo 3 (trechos do índice) é justamente o que falta aqui.
 * `tests/unit/aviso-sem-preparo-na-leitura-direta.test.tsx` compara os dois.
 */
import { caminhoDaOrganizacao } from "@/lib/ai/knowledge/caminho-do-arquivo";
import { canonizarTipoDeFonte } from "@/lib/ai/rag/tipos-de-fonte";

export interface LinhaDoAcervo {
  id: string;
  name: string;
  source_type: string;
  chunks_count: number;
  last_index_status: string | null;
  is_active?: boolean;
  source_metadata: Record<string, unknown> | null;
  /** No máximo UM par: a pergunta é se existe algum, não quantos são. */
  pares: { id: string }[] | null;
}

function lidoSemPreparo(linha: LinhaDoAcervo, orgId: string): boolean {
  const tipo = canonizarTipoDeFonte(linha.source_type) ?? "faq";
  if (tipo === "faq" && (linha.pares?.length ?? 0) > 0) return true;
  // Preparo que falhou pode ser arquivo ilegível ou sumido do Storage, e só
  // baixando o arquivo se saberia. Na dúvida, o aviso fica e leva ao acervo,
  // que mostra o motivo.
  if (linha.last_index_status === "failed") return false;
  return caminhoDaOrganizacao(linha.source_metadata?.blob_path, orgId);
}

/** Troca os dados do arquivo pela resposta: o navegador não precisa deles. */
export function materiaisParaATela(linhas: readonly LinhaDoAcervo[], orgId: string) {
  return linhas.map((linha) => {
    const { source_metadata: _arquivo, pares: _pares, ...material } = linha;
    return { ...material, lido_sem_preparo: lidoSemPreparo(linha, orgId) };
  });
}
