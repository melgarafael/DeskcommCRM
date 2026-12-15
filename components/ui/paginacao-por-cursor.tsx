"use client";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { CaretDoubleLeft, CaretLeft, CaretRight } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * Navegação quando a API fornece cursor (ou página + `has_more`) e não conhece
 * o total. Mesmo desenho do `Paginacao` — ícones, espaçamento, seletor de
 * tamanho —, sem "Mostrando x–y de N" nem números de página, que exigiriam um
 * total que a origem não tem.
 */
export function PaginacaoPorCursor({
  pagina,
  temProxima,
  carregando,
  onPagina,
  onProxima,
  tamanho,
  onTamanho,
  tamanhos = [20, 50, 100],
  className,
}: {
  pagina: number;
  temProxima: boolean;
  carregando: boolean;
  onPagina: (pagina: number) => void;
  onProxima: () => void;
  /** Com `tamanho` e `onTamanho`, o seletor de itens por página aparece. */
  tamanho?: number;
  onTamanho?: (tamanho: number) => void;
  tamanhos?: readonly number[];
  className?: string;
}) {
  const t = useT();
  return (
    <nav
      aria-label={t("Paginação")}
      data-testid="paginacao-por-cursor"
      className={cn("flex flex-wrap items-center justify-between gap-3 text-sm", className)}
    >
      <div className="flex items-center gap-3 text-text-muted">
        <span>{t("página {atual}").replace("{atual}", String(pagina))}</span>
        {onTamanho && tamanho !== undefined && (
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
      {(pagina > 1 || temProxima) && (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="max-sm:hidden"
            disabled={pagina === 1 || carregando}
            onClick={() => onPagina(1)}
            aria-label={t("Primeira página")}
          >
            <CaretDoubleLeft size={14} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={pagina === 1 || carregando}
            onClick={() => onPagina(pagina - 1)}
            aria-label={t("Página anterior")}
          >
            <CaretLeft size={14} aria-hidden />
          </Button>
          <span aria-current="page" className="px-2">
            {pagina}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={!temProxima || carregando}
            onClick={onProxima}
            aria-label={t("Próxima página")}
          >
            <CaretRight size={14} aria-hidden />
          </Button>
        </div>
      )}
    </nav>
  );
}
