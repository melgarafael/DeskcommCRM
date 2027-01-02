/**
 * Roda uma receita pronta na conexão aberta, pelo caminho que ela tiver: SQL no
 * banco, ou a API da loja. Ponto único da ferramenta do agente, da prévia e da
 * conferência de item, para as três não divergirem.
 */
import type { Dialeto } from "../dialeto";
import type { DefinicaoDeReceita } from "./tipos";

export async function executarReceitaPronta(
  dialeto: Dialeto,
  receita: DefinicaoDeReceita,
  pedido: { fixos: unknown; busca: unknown; limite: number; limiteMax: number; idDoItem?: string },
) {
  const { fixos, busca, limite, limiteMax, idDoItem } = pedido;
  if (dialeto.consultarPelaApi) {
    return dialeto.consultarPelaApi({ receita: receita.id, busca, limite, idDoItem }, { limiteMax });
  }
  const { sql, valores } = receita.montar(fixos, busca, limite, idDoItem);
  // As tabelas e colunas saem dos FIXOS: a receita do WordPress só pede as
  // tabelas de categoria quando o administrador mapeou alguma.
  return dialeto.executarReceita(
    { sql, valores, tabelas: receita.tabelas(fixos), colunasPorTabela: receita.colunas(fixos) },
    { limiteMax },
  );
}
