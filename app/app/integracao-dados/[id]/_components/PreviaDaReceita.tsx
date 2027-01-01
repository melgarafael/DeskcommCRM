"use client";

import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { VARIACOES_NAO_LIDAS } from "@/lib/external-db/receitas/woocommerce";

/**
 * As linhas da pré-visualização, escritas para quem administra. As receitas
 * devolvem nomes de coluna e códigos da loja em formato fixo, porque é o que o
 * agente lê; aqui, só na tela, eles viram texto no idioma da pessoa. Coluna que
 * o administrador mapeou não está no mapa e aparece como ele a chamou.
 */
export interface DadosDaPrevia {
  colunas: string[];
  linhas: Record<string, unknown>[];
  linhas_devolvidas: number;
  truncado?: boolean;
}

export function PreviaDaReceita({ previa }: { previa: DadosDaPrevia }) {
  const t = useT();
  const nomes = new Map<string, string>([
    ["id", "ID"],
    ["titulo", t("Título")],
    ["preco", t("Preço")],
    ["sku", "SKU"],
    ["estoque", t("Estoque")],
    ["quantidade", t("Quantidade")],
    ["variacoes", t("Variações")],
    ["link", t("Link")],
    ["termo", t("Busca")],
  ]);
  const estados = new Map<string, string>([
    ["instock", t("Em estoque")],
    ["outofstock", t("Sem estoque")],
    ["onbackorder", t("Sob encomenda")],
  ]);

  /** "Tamanho: M | preco=320 | estoque=outofstock" vira "Tamanho: M, Preço: 320, …". */
  const variacao = (bruta: string) =>
    bruta
      .split(" | ")
      .map((parte) => {
        const corte = parte.indexOf("=");
        const nome = corte > 0 ? nomes.get(parte.slice(0, corte)) : undefined;
        if (!nome) return parte;
        const valor = parte.slice(corte + 1);
        return `${nome}: ${estados.get(valor) ?? (valor === "sem preço" ? t("sem preço") : valor)}`;
      })
      .join(", ");

  const celula = (coluna: string, valor: unknown) => {
    const texto = String(valor ?? "");
    if (coluna === "estoque") return estados.get(texto) ?? texto;
    if (coluna === "variacoes" && texto.includes(" | ")) {
      return (
        <ul className="space-y-1">
          {texto.split("; ").map((v, i) => (
            <li key={i}>{variacao(v)}</li>
          ))}
        </ul>
      );
    }
    if (texto === VARIACOES_NAO_LIDAS) return t("não foi possível ler as variações agora");
    if (coluna === "link" && /^https?:\/\//.test(texto)) {
      return (
        <a href={texto} target="_blank" rel="noopener noreferrer" className="text-accent underline">
          {t("Abrir")}
        </a>
      );
    }
    return texto;
  };

  return (
    <div className="mt-3 border-t pt-2">
      <p className="mb-1 text-xs text-muted-foreground">
        {t("Pré-visualização (até 5 linhas)")} — {previa.linhas_devolvidas}{" "}
        {previa.linhas_devolvidas === 1 ? t("linha") : t("linhas")}
        {previa.truncado ? ` · ${t("truncado")}` : ""}
      </p>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {previa.colunas.map((c) => (
                <TableCell key={c} className="text-xs font-medium">
                  {nomes.get(c) ?? c}
                </TableCell>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {previa.linhas.map((linha, i) => (
              <TableRow key={i}>
                {previa.colunas.map((c) => (
                  <TableCell key={c} className="text-xs">
                    {celula(c, linha[c])}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
