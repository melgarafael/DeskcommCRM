/**
 * Fragmentos → o que o corte grava em `lib/novidades/novidades.json`.
 *
 * O CHANGELOG é para quem instala e opera; as novidades são para quem USA. O
 * fragmento já carrega as duas coisas, e este módulo extrai a segunda no mesmo
 * corte que monta a primeira — sem passo extra, e no mesmo commit do PR de
 * release.
 *
 * Módulo PURO: recebe dado, devolve dado. Quem lê e grava o arquivo é o CLI.
 */
import {
  ArquivoDeNovidades,
  compararVersoes,
  FORMATO_DAS_NOVIDADES,
  type ItemDeNovidade,
  MAXIMO_DE_RELEASES,
} from "@/lib/novidades/tipos";

import type { Fragmento } from "./fragmento";

/** Os itens que os fragmentos declaram, na ordem dos arquivos. */
export function itensDeNovidade(fragmentos: readonly Fragmento[]): ItemDeNovidade[] {
  return fragmentos.flatMap((f) => {
    if (!f.novidade) return [];
    const item: ItemDeNovidade = { texto: f.novidade.pt, tela: f.novidade.tela };
    if (f.novidade.es) item.es = f.novidade.es;
    if (f.novidade.en) item.en = f.novidade.en;
    return [item];
  });
}

/**
 * O arquivo depois do corte de `versao`.
 *
 * - Sem item nenhum, devolve o arquivo como veio: uma release sem novidade não
 *   ocupa uma das 20 vagas e não vira modal vazio.
 * - A versão que já estava (corte refeito) é SUBSTITUÍDA, nunca duplicada.
 * - Mais recente primeiro, no máximo `MAXIMO_DE_RELEASES`.
 */
export function registrarNovidades(
  atual: ArquivoDeNovidades,
  fragmentos: readonly Fragmento[],
  versao: string,
  data: string,
): ArquivoDeNovidades {
  const itens = itensDeNovidade(fragmentos);
  if (itens.length === 0) return atual;

  const outras = atual.releases.filter((r) => r.versao !== versao);
  const releases = [{ versao, data, itens }, ...outras]
    .sort((a, b) => {
      const d = compararVersoes(b.versao, a.versao);
      return Number.isNaN(d) ? 0 : d;
    })
    .slice(0, MAXIMO_DE_RELEASES);
  // `parse`, e não confiança no que se montou: o arquivo que sai do corte passa
  // pelo mesmo schema que o app usa para ler (limites de texto e de data inclusive).
  return ArquivoDeNovidades.parse({ formato: FORMATO_DAS_NOVIDADES, releases });
}

/** O texto exato do arquivo: dois espaços, quebra de linha final. */
export function serializarNovidades(arquivo: ArquivoDeNovidades): string {
  return `${JSON.stringify(arquivo, null, 2)}\n`;
}

/**
 * Os fragmentos que anunciam capacidade nova sem dizer a quem usa. É AVISO e
 * nunca erro: nem toda capacidade nova é visível a quem usa (uma integração,
 * uma opção de instalação), e travar o corte por isso empurraria o autor a
 * inventar uma frase para calar o gate.
 */
export function capacidadesSemNovidade(fragmentos: readonly Fragmento[]): string[] {
  return fragmentos
    .filter((f) => f.impacto === "capacidade_nova" && !f.novidade)
    .map((f) => f.arquivo);
}
