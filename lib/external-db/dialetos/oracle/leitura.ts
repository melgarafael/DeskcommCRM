/**
 * Leitura paginada do Oracle. A montagem do SELECT e o vocabulário de filtros são
 * os de `lib/external-db/montagem.ts` (comuns aos motores); aqui só a sintaxe do
 * Oracle, o `execute` com binds e o formato do binário (`0x…`).
 *
 * No Oracle 12c+ a paginação é `OFFSET n ROWS FETCH NEXT m ROWS ONLY`; os binds
 * são posicionais (`:1`, `:2`...). A execução passa sempre por `consultarOracle`,
 * que abre a transação com `SET TRANSACTION READ ONLY` antes do SELECT.
 *
 * Receita não é suportada neste motor nesta fatia: o dialeto responde
 * `LeituraInvalidaError("receita_nao_suportada_no_motor")` como o PostgreSQL.
 */
import {
  LeituraInvalidaError,
  montarConsultaCom,
  serializarLinha,
  type SintaxeSql,
} from "../../montagem";
import type { ResultadoDeLeitura } from "../../leitura";
import type { PedidoDeLeitura } from "../../types";
import { consultarOracle, type PoolOracle } from "./conexao";

export const SINTAXE_ORACLE: SintaxeSql = {
  quotar: (nome) => `"${nome.replace(/"/g, '""')}"`,
  marcador: (values, valor) => {
    values.push(valor);
    return `:${values.length}`;
  },
  escaparLike: (valor) => valor.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_"),
  comparaTexto: (coluna, marcador) =>
    `replace(lower(cast(${coluna} as varchar2(4000))), ' ', '') like ${marcador} escape '\\'`,
  paginar: (limite, offset) => `offset ${offset} rows fetch next ${limite} rows only`,
};

export async function lerTabelaOracle(
  pool: PoolOracle,
  usuario: string,
  pedido: PedidoDeLeitura,
  permitidas: ReadonlySet<string>,
  opcoes: { limiteMax?: number } = {},
): Promise<ResultadoDeLeitura> {
  const owner = usuario.toUpperCase();
  // No Oracle o "schema" da API é o owner do usuário conectado.
  if (pedido.schema !== owner) throw new LeituraInvalidaError("schema_inexistente");
  const { text, values, limite, offset } = montarConsultaCom(SINTAXE_ORACLE, pedido, permitidas, opcoes);
  const resultado = await consultarOracle<Record<string, unknown>>(pool, text, values);
  return {
    colunas: resultado.fields.map((f) => f.name),
    linhas: resultado.rows.map((l) => serializarLinha(l, "0x")),
    limite,
    offset,
  };
}
