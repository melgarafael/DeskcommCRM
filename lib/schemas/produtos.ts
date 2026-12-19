import { z } from "zod";

import { MAXIMO_DE_FOTOS } from "@/lib/catalogo/fotos";

/**
 * O CONTRATO DO CATÁLOGO — um só, lido pela tela E pela rota.
 *
 * ⚠️ Um schema por lado é como nasce controle decorativo: a tela oferece um
 * campo, a rota descarta o que não conhece, e o dono da loja clica em algo que
 * não faz nada. O repo já pagou isso — a tela de tipos de agendamento tem um
 * botão "Reativar" que manda um campo que o Zod da rota ignora, e a resposta
 * volta 422 sem explicar. Aqui os dois lados importam daqui.
 */

/** Como o produto entrou no catálogo. Vocabulário ABERTO, sem CHECK no banco. */
export const ORIGENS_DO_PRODUTO = ["manual", "planilha", "nuvemshop"] as const;
export type OrigemDoProduto = (typeof ORIGENS_DO_PRODUTO)[number];

/**
 * Preço em texto livre → centavos.
 *
 * ⚠️ Uma loja de rua manda "R$ 5.499,00", "5499,00", "5.499" e "5499". As
 * quatro formas significam a mesma coisa, e adivinhar errado é caro nos dois
 * sentidos: ler "5.499" como 5,499 põe um iPhone a cinco reais; ler "5,49" como
 * 549 cobra cem vezes mais.
 *
 * A regra que desfaz a ambiguidade: o ÚLTIMO separador manda, e o critério é o
 * TAMANHO do grupo depois dele. Um grupo de milhar tem SEMPRE três dígitos —
 * é o que "milhar" quer dizer. Logo um ou dois dígitos depois do último
 * separador não podem ser milhar: só podem ser centavos.
 *
 * ⚠️ Esta regra dizia "exatamente dois dígitos", e um dígito caía no ramo do
 * milhar. Um dígito é justamente o que o Excel EMITE: uma célula formatada como
 * número exibindo `1.299,90` sai no CSV como `1299,9`, porque a planilha corta
 * o zero final. Medido no fonte que estava na main:
 *
 *     "1299,9"  ->  1299900  =  R$ 12.999,00     (dez vezes o preço)
 *     "1299.9"  ->  1299900  =  R$ 12.999,00
 *
 * Sem recusar e sem avisar — o catálogo nascia com o preço errado e o agente
 * respondia esse preço ao cliente, que é o desfecho que este arquivo existe
 * para impedir. A suíte ficava verde: nenhum caso tinha um único dígito.
 *
 * ⚠️ E a limpeza APAGAVA as letras em vez de recusar a célula, o que colava os
 * dígitos do que estivesse junto:
 *
 *     "R$ 5.499,00 (promo ate 10)"  ->  R$ 54.990.010,00
 *     "de 89,90 por 49,90"          ->  R$ 899.049,90
 *
 * Agora só o símbolo da moeda e o espaço saem; qualquer outro caractere faz a
 * função devolver `null`. Preço é o campo onde adivinhar custa caro, então ele
 * falha FECHADO: a linha vira erro com motivo, que a pessoa lê e corrige, em
 * vez de virar um número plausível que ninguém confere.
 */
export function precoParaCentavos(entrada: string): number | null {
  // Só moeda e espaço são ruído conhecido. O `\u00A0` é o espaço não-quebrável
  // que o Excel gera ao formatar como moeda, e ele não casa `\s` em toda engine.
  const semRuido = entrada.replace(/\u00A0/g, " ").replace(/R\$/gi, " ").trim();
  // Qualquer coisa fora de dígito e separador significa que não sabemos ler
  // esta célula — e não saber é um desfecho melhor que chutar.
  if (!/^\d[\d.,]*$/.test(semRuido)) return null;
  const limpo = semRuido;

  const ultimoPonto = limpo.lastIndexOf(".");
  const ultimaVirgula = limpo.lastIndexOf(",");
  const corte = Math.max(ultimoPonto, ultimaVirgula);

  let inteiros = limpo;
  let decimais = "";
  if (corte !== -1) {
    const depois = limpo.slice(corte + 1);
    // Um ou dois dígitos depois do último separador = centavos, porque grupo de
    // milhar tem sempre TRÊS. Três dígitos, ou nenhum, é separador de milhar.
    if (/^\d{1,2}$/.test(depois)) {
      inteiros = limpo.slice(0, corte);
      decimais = depois;
    }
  }

  const so = inteiros.replace(/[.,]/g, "");
  if (so === "" || !/^\d+$/.test(so)) return null;
  return Number(so) * 100 + Number(decimais.padEnd(2, "0") || 0);
}

const codigo = z
  .string()
  .trim()
  .min(1, "o código não pode ficar em branco")
  .max(60)
  // Sem espaço nas pontas nem espaço duplo: o código é identidade, e "IP15 "
  // criando uma segunda linha de "IP15" é duplicata que ninguém vê.
  .transform((v) => v.replace(/\s+/g, " "));

const nome = z.string().trim().min(2, "o nome precisa de ao menos 2 letras").max(200);

/**
 * A FOTO QUE VEM POR URL — a lista que a rota BAIXA e guarda (#3587, fatia 1).
 *
 * A régua é a mesma da planilha (`lib/catalogo/planilha.ts`, `fotosDaLinha`):
 * `new URL` porque é a régua do que o `fetch` do servidor consegue abrir — um
 * `data:`/`file:`/`ftp:` passaria como string e morreria longe de quem escreveu
 * — e o teto de itens é o mesmo CHECK da coluna (`MAXIMO_DE_FOTOS`).
 *
 * ⚠️ Isto é URL de ENTRADA, não o valor da coluna: `catalog_products.fotos`
 * guarda CAMINHOS no bucket, e quem transforma uma coisa na outra é a rota,
 * chamando o MESMO `guardarFotosPorUrl` da importação. Por isso o campo é
 * separado do corpo antes de qualquer insert/update — um `{...parsed.data}` com
 * esta lista dentro gravaria links de terceiro numa coluna que só aceita
 * caminho nosso (e `fotoPertenceAoProduto` os descartaria na leitura: a foto
 * sumiria sem erro).
 *
 * O que o Zod recusa aqui é recusa do CORPO INTEIRO, como a linha da planilha,
 * e não "ignora esta foto": guardar 3 das 5 deixaria a capa errada sem ninguém
 * perceber. O que não dá para decidir sem baixar (link morto, arquivo que não é
 * JPG/PNG, acima de 5 MB) é recusado pela rota, com o motivo do downloader.
 */
const urlDeFoto = z.string().trim().min(1, "a foto está em branco").max(2000);

/** O que o `fetch` do servidor consegue abrir: `data:`/`file:`/`ftp:` não. */
function ehEnderecoHttp(valor: string): boolean {
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
}

/**
 * A lista, na ordem da capa. A recusa nomeia o ITEM (posição e URL) porque o
 * conserto é no corpo de quem chamou, não no servidor.
 */
const fotos = z
  .array(urlDeFoto)
  .max(MAXIMO_DE_FOTOS, `a lista aceita no máximo ${MAXIMO_DE_FOTOS} fotos, na ordem da capa`)
  .superRefine((lista, ctx) => {
    lista.forEach((valor, indice) => {
      if (ehEnderecoHttp(valor)) return;
      ctx.addIssue({
        code: "custom",
        path: [indice],
        message: `a foto ${indice + 1} não é um endereço http(s): ${valor}`,
      });
    });
  });

/**
 * `fim_em` antes de `inicio_em` é corpo inválido, não erro do banco (#5149).
 * O `check` do banco também recusa o par (e cobre o PATCH que manda só uma
 * ponta contra a linha guardada); aqui a recusa sai como 422 com o campo
 * nomeado, sem depender de o banco responder `23514`.
 */
const MENSAGEM_FIM_ANTES_DO_INICIO = "O fim não pode ser antes do início.";

function fimDepoisDoInicio(d: { inicio_em?: string | null; fim_em?: string | null }): boolean {
  if (!d.inicio_em || !d.fim_em) return true;
  return new Date(d.fim_em).getTime() >= new Date(d.inicio_em).getTime();
}

const produtoBaseSchema = z.object({
  codigo,
  nome,
  descricao: z.string().trim().max(2000).optional(),
  marca: z.string().trim().max(80).optional(),
  categoria: z.string().trim().max(80).optional(),
  capacidade: z.string().trim().max(60).optional(),
  preco_cents: z.number().int().min(0, "preço não pode ser negativo"),
  // ⚠️ `moeda` NÃO entra aqui de propósito, e a ausência é a regra.
  //
  // Ela esteve neste schema e era controle decorativo ao contrário: a rota
  // aceitava a moeda do corpo, mas NENHUMA tela oferecia o campo — nem o
  // formulário de "Novo produto" nem a planilha —, então o único jeito de um
  // produto não ser BRL era chamar a API por fora do produto. Quem escolhe a
  // moeda é a organização (`organizations.currency`, migration 0208), e o
  // servidor a copia na escrita via `moedaDaOrganizacao()`.
  //
  // Fora do schema, o Zod descarta a chave: um corpo com `moeda` não falha, é
  // ignorado — corpo não decide unidade, como não decide escopo. Some também
  // do `produtoPatchSchema` (que é este `.partial()`), e isso é o certo: a
  // linha guarda a moeda com que nasceu.
  custo_cents: z.number().int().min(0).nullable().optional(),
  controla_estoque: z.boolean().default(true),
  quantidade: z.number().int().min(0).default(0),
  ativo: z.boolean().default(true),
  imagem_url: z.string().trim().url().max(2000).optional(),
  /**
   * #5149 — item DATADO (show, sessão, programação). `inicio_em` é o instante
   * do início; `fim_em` é o fim de temporada/exposição, opcional. O item de
   * loja comum simplesmente não manda os dois. Instante ISO com fuso — o
   * mesmo formato que `crm_list_dated_items` devolve pronto.
   */
  inicio_em: z.string().datetime({ offset: true }).nullable().optional(),
  fim_em: z.string().datetime({ offset: true }).nullable().optional(),
  /** As URLs das fotos, na ordem da capa (ver `fotos` acima). */
  fotos: fotos.optional(),
});

export const produtoCreateSchema = produtoBaseSchema.refine(fimDepoisDoInicio, {
  path: ["fim_em"],
  message: MENSAGEM_FIM_ANTES_DO_INICIO,
});

/**
 * Tudo opcional: o PATCH muda o que veio e não encosta no resto.
 *
 * ⚠️ `.partial()` sozinho NÃO basta: o Zod 4 mantém o `.default()` do campo, e
 * um PATCH só de preço saía com `quantidade: 0`, `controla_estoque: true` e
 * `ativo: true`, zerando o estoque e reativando o produto. Os campos com default
 * são redeclarados aqui, sem ele.
 */
export const produtoPatchSchema = produtoBaseSchema
  .partial()
  .extend({
    controla_estoque: z.boolean().optional(),
    quantidade: z.number().int().min(0).optional(),
    ativo: z.boolean().optional(),
  })
  .refine(fimDepoisDoInicio, { path: ["fim_em"], message: MENSAGEM_FIM_ANTES_DO_INICIO });

export type ProdutoCreate = z.infer<typeof produtoCreateSchema>;
export type ProdutoPatch = z.infer<typeof produtoPatchSchema>;

export interface Produto {
  id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  marca: string | null;
  categoria: string | null;
  capacidade: string | null;
  preco_cents: number;
  moeda: string;
  /** Só vem para gestor ou acima (`comCustoDoCatalogo`). */
  custo_cents?: number | null;
  controla_estoque: boolean;
  quantidade: number;
  ativo: boolean;
  origem: string;
  imagem_url: string | null;
  /** #5149 (migration 9736): início do item datado; `null` em item de loja comum. */
  inicio_em?: string | null;
  /** #5149 (migration 9736): fim de temporada/exposição, quando houver. */
  fim_em?: string | null;
  /** Caminhos em `catalog-photos`, na ordem da tela (migration 0390). */
  fotos: string[];
  updated_at: string;
}

/**
 * As colunas que a tela e a rota leem — uma lista, não duas. SEM `custo_cents`:
 * a coluna não tem SELECT para a sessão (migration 9764). Gestor ou acima
 * recebe o custo por `comCustoDoCatalogo` (`lib/catalogo/custo-do-produto.ts`).
 */
export const COLUNAS_DO_PRODUTO =
  "id, codigo, nome, descricao, marca, categoria, capacidade, preco_cents, moeda, " +
  "controla_estoque, quantidade, ativo, origem, imagem_url, inicio_em, fim_em, fotos, updated_at";
