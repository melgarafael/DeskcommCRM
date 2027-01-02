/**
 * A loja ligada pela chave de leitura. Não há tabela para listar nem SQL para
 * rodar: o único caminho é a receita de produtos, e o que não é dela responde
 * vazio ou recusa. Não há pool: cada pergunta é um pedido HTTPS.
 */
import { cortarPelosTetos } from "../../corte";
import type { Dialeto } from "../../dialeto";
import type { ResultadoDeTeste } from "../../conexao";
import { LeituraInvalidaError } from "../../leitura";
import { PARAMETROS_DA_BUSCA_WOOCOMMERCE, RECEITA_WOOCOMMERCE_PRODUTOS } from "../../receitas/woocommerce";
import type { ConexaoExterna } from "../../types";

import { criarLeitorDaLoja, ErroDaLoja, type LeitorDaLoja } from "./cliente";
import { AVISO_LOJA_SEM_PRODUTOS, FRASE_DA_FALHA } from "./falhas";
import { buscarProdutos } from "./produtos";

const recusar = (): never => {
  throw new LeituraInvalidaError("receita_nao_suportada_no_motor");
};

export function criarDialetoDaLoja(
  conexao: ConexaoExterna,
  ler: LeitorDaLoja = criarLeitorDaLoja(conexao),
): Dialeto {
  return {
    listarTabelas: async () => [],
    catalogoCompleto: async () => [],
    colunasDaTabela: async () => null,
    lerTabela: async () => recusar(),
    schemaDasReceitas: () => recusar(),
    executarReceita: async () => recusar(),
    consultarPelaApi: async (pedido, { limiteMax }) => {
      if (pedido.receita !== RECEITA_WOOCOMMERCE_PRODUTOS.id) return recusar();
      const { colunas, linhas } = await buscarProdutos(
        ler,
        PARAMETROS_DA_BUSCA_WOOCOMMERCE.parse(pedido.busca),
        pedido.limite,
        pedido.idDoItem,
      );
      return { colunas, offset: 0, ...cortarPelosTetos(linhas, limiteMax, conexao.maxResponseBytes) };
    },
  };
}

export async function testarLoja(
  conexao: ConexaoExterna,
  ler: LeitorDaLoja = criarLeitorDaLoja(conexao),
): Promise<ResultadoDeTeste> {
  try {
    const { itens } = await ler("products", { status: "publish", per_page: "1", _fields: "id" });
    return itens.length > 0 ? { ok: true } : { ok: true, aviso: AVISO_LOJA_SEM_PRODUTOS };
  } catch (e) {
    return { ok: false, erro: e instanceof ErroDaLoja ? e.message : FRASE_DA_FALHA.loja_com_erro };
  }
}
