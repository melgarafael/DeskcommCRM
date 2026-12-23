/**
 * O dialeto do Oracle: leitura de catálogo e de tabelas/view no mesmo contrato
 * dos outros motores. Receitas ficam de fora nesta fatia: o caminho responde
 * `receita_nao_suportada_no_motor`, igual ao PostgreSQL.
 */
import type { RegraDeFontes } from "../../fontes";
import { criarDialetoDeLeitura, type Dialeto } from "../../dialeto";
import { LeituraInvalidaError } from "../../montagem";
import type { ConexaoExterna } from "../../types";
import { obterPoolOracle } from "./conexao";
import { descreverTabelaOracle, listarTabelasOracle } from "./introspeccao";
import { lerTabelaOracle } from "./leitura";

export function criarDialetoOracle(conexao: ConexaoExterna, regra: RegraDeFontes): Dialeto {
  const pool = obterPoolOracle(conexao);
  const usuario = conexao.username;
  return criarDialetoDeLeitura(
    {
      listarTabelas: async () => listarTabelasOracle(await pool, usuario),
      descreverTabela: async (schema, tabela) =>
        descreverTabelaOracle(await pool, usuario, schema, tabela),
      lerTabela: async (pedido, permitidas, opcoes) =>
        lerTabelaOracle(await pool, usuario, pedido, permitidas, opcoes),
      schemaDasReceitas: () => {
        throw new LeituraInvalidaError("receita_nao_suportada_no_motor");
      },
      executarReceita: async () => {
        throw new LeituraInvalidaError("receita_nao_suportada_no_motor");
      },
    },
    regra,
  );
}
