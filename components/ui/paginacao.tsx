"use client";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { CaretDoubleLeft, CaretDoubleRight, CaretLeft, CaretRight } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * Os números que cabem no rodapé: sempre a primeira e a última, a atual e as
 * vizinhas; o resto vira reticências. Com 7 páginas ou menos, todas.
 */
export function paginasVisiveis(atual: number, total: number): Array<number | "…"> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const meio = [atual - 1, atual, atual + 1].filter((n) => n > 1 && n < total);
  const saida: Array<number | "…"> = [1];
  if (meio[0]! > 2) saida.push("…");
  saida.push(...meio);
  if (meio[meio.length - 1]! < total - 1) saida.push("…");
  saida.push(total);
  return saida;
}

interface Props {
  pagina: number;
  totalDePaginas: number;
  total: number;
  tamanho: number;
  onPagina: (pagina: number) => void;
  /** Sem ele, o seletor de tamanho não aparece. */
  onTamanho?: (tamanho: number) => void;
  tamanhos?: readonly number[];
  /** Enquanto a próxima página chega: os botões não aceitam outro clique. */
  carregando?: boolean;
  className?: string;
}

/**
 * Rodapé de tabela paginada: "Mostrando 21–40 de 347", tamanho da página e
 * navegação numerada. Os números só estão na tela larga; no celular sobram
 * anterior/próxima e "página 2 de 18", que cabem numa linha.
 */
export function Paginacao({
  pagina,
  totalDePaginas,
  total,
  tamanho,
  onPagina,
  onTamanho,
  tamanhos = [20, 50, 100],
  carregando = false,
  className,
}: Props) {
  const t = useT();
  const inicio = total === 0 ? 0 : (pagina - 1) * tamanho + 1;
  const fim = Math.min(pagina * tamanho, total);
  const naPrimeira = pagina <= 1;
  const naUltima = pagina >= totalDePaginas;

  return (
    <nav
      aria-label={t("Paginação")}
      data-testid="paginacao"
      className={cn("flex flex-wrap items-center justify-between gap-3 text-sm", className)}
    >
      <div className="flex items-center gap-3 text-text-muted">
        <span data-testid="paginacao-resumo">
          {t("Mostrando {inicio}–{fim} de {total}")
            .replace("{inicio}", String(inicio))
            .replace("{fim}", String(fim))
            .replace("{total}", String(total))}
        </span>
        {onTamanho && (
          <Select value={String(tamanho)} onValueChange={(v) => onTamanho(Number(v))}>
            <SelectTrigger className="h-8 w-[84px] text-sm" aria-label={t("Itens por página")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {tamanhos.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="max-sm:hidden"
          onClick={() => onPagina(1)}
          disabled={naPrimeira || carregando}
          aria-label={t("Primeira página")}
        >
          <CaretDoubleLeft size={14} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onPagina(pagina - 1)}
          disabled={naPrimeira || carregando}
          aria-label={t("Página anterior")}
        >
          <CaretLeft size={14} aria-hidden />
        </Button>

        <span className="px-2 text-text-muted sm:hidden">
          {pagina} / {totalDePaginas}
        </span>
        {paginasVisiveis(pagina, totalDePaginas).map((n, i) =>
          n === "…" ? (
            <span key={`r${i}`} className="px-1 text-text-muted max-sm:hidden" aria-hidden>
              …
            </span>
          ) : (
            <Button
              key={n}
              variant={n === pagina ? "outline" : "ghost"}
              size="sm"
              className="min-w-8 px-2 max-sm:hidden"
              onClick={() => onPagina(n)}
              disabled={carregando && n !== pagina}
              aria-label={`${t("Página")} ${n}`}
              aria-current={n === pagina ? "page" : undefined}
            >
              {n}
            </Button>
          ),
        )}

        <Button
          variant="ghost"
          size="sm"
          onClick={() => onPagina(pagina + 1)}
          disabled={naUltima || carregando}
          aria-label={t("Próxima página")}
        >
          <CaretRight size={14} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="max-sm:hidden"
          onClick={() => onPagina(totalDePaginas)}
          disabled={naUltima || carregando}
          aria-label={t("Última página")}
        >
          <CaretDoubleRight size={14} aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
