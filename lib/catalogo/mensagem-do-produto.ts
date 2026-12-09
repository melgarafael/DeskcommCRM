import type { Produto } from "@/lib/schemas/produtos";

const MOEDA_VALIDA = /^[A-Z]{3}$/;

export function formatarPrecoProduto(
  precoCents: number,
  moeda: string | null | undefined,
  locale: string,
): string {
  const codigo = moeda && MOEDA_VALIDA.test(moeda.toUpperCase()) ? moeda.toUpperCase() : "BRL";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: codigo,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(precoCents / 100);
}

export function montarMensagemDoProduto(
  produto: Pick<Produto, "nome" | "codigo" | "descricao" | "preco_cents" | "moeda">,
  quantidade: number,
  locale: string,
  t: (texto: string) => string = (texto) => texto,
): string {
  const qtd = Math.max(1, Math.floor(quantidade));
  const unitario = formatarPrecoProduto(produto.preco_cents, produto.moeda, locale);
  const cabecalho = produto.codigo ? `*${produto.nome}* (${produto.codigo})` : `*${produto.nome}*`;
  const linhas = [cabecalho];

  if (qtd === 1) {
    linhas.push(`${t("Preço")}: ${unitario}`);
  } else {
    const total = formatarPrecoProduto(produto.preco_cents * qtd, produto.moeda, locale);
    linhas.push(`${t("Quantidade")}: ${qtd} · ${t("Unitário")}: ${unitario}`);
    linhas.push(`${t("Total")}: ${total}`);
  }

  const descricao = produto.descricao?.trim();
  if (descricao) {
    linhas.push("", descricao.length > 280 ? `${descricao.slice(0, 277)}...` : descricao);
  }

  return linhas.join("\n");
}

export function calcularNovoValorNegocio(
  valorAtualCents: number | null | undefined,
  precoUnitarioCents: number,
  quantidade: number,
  modo: "somar" | "substituir",
): number {
  const qtd = Math.max(1, Math.floor(quantidade));
  const acrescimo = Math.max(0, Math.round(precoUnitarioCents)) * qtd;
  if (modo === "substituir") return acrescimo;
  const base = Math.max(0, Math.round(valorAtualCents ?? 0));
  return base + acrescimo;
}
