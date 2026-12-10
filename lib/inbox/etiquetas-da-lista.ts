/**
 * A ORDEM DAS ETIQUETAS NA LISTA, como função pura (#5212, item 2).
 *
 * A régua mora aqui, e não dentro do componente, pela mesma razão que
 * `esperaDaConversa` e `comandoDaConversa` moram em `lib/`: a lista desenha ~200
 * linhas, e uma regra de ordem que só se prova renderizando a linha inteira
 * (com React, provider de cores e DOM) é uma regra que ninguém consegue medir
 * quando ela quebra. O componente chama esta função e o teste abaixo a mede
 * caso a caso.
 *
 * ═══ O QUE "COR PRIMEIRO" QUER DIZER ═══
 *
 * A issue (#5212, item 2) é de ORDEM, não de pintura: "as etiquetas com cor
 * definida no vocabulário vêm antes das sem cor, para as que a empresa marcou
 * como importantes aparecerem primeiro". Com o teto de quatro (#5214) isso
 * decide O QUE APARECE — sem a ordem, uma etiqueta colorida podia cair no `+N`
 * atrás de três sem cor.
 *
 * Duas garantias que a função precisa manter, e que os testes prendem:
 *
 *   1. **Estável:** dentro de cada grupo a ordem de origem fica. Reordenar por
 *      cor não pode embaralhar as do contato entre si, nem as da conversa.
 *   2. **Inócua sem vocabulário:** mapa vazio (fora do provider, organização
 *      sem cor nenhuma) devolve a mesma lista, na mesma ordem. Quem não usa cor
 *      não vê a lista mudar.
 *
 * A cor é lida pela chave canônica (`chaveDaEtiqueta`, a mesma do chip): "VIP"
 * no contato e "vip" no vocabulário são a MESMA etiqueta, e uma delas não pode
 * ficar de fora do grupo colorido por causa da caixa.
 */
import { chaveDaEtiqueta, type CoresPorEtiqueta } from "@/lib/tags/cor-da-etiqueta";

export function ordenarEtiquetasDaLista(
  tags: readonly string[],
  cores: CoresPorEtiqueta,
): string[] {
  const comCor: string[] = [];
  const semCor: string[] = [];
  for (const tag of tags) {
    if (cores[chaveDaEtiqueta(tag)]) comCor.push(tag);
    else semCor.push(tag);
  }
  return [...comCor, ...semCor];
}
