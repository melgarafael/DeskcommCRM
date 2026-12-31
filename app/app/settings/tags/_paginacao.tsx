"use client";

import { useRouter } from "next/navigation";
import { Paginacao } from "@/components/ui/paginacao";
import { useT } from "@/hooks/i18n/useT";

export function PaginacaoDeTags({
  pagina,
  tamanho,
  total,
  busca,
  ordem,
}: {
  pagina: number;
  tamanho: number;
  total: number;
  busca: string;
  ordem: "asc" | "desc";
}) {
  const router = useRouter();
  const t = useT();
  function ir(page: number, pageSize: number, direction: "asc" | "desc") {
    const query = new URLSearchParams({
      page: String(page),
      tamanho: String(pageSize),
      busca,
      ordem: direction,
    });
    router.push(`/app/settings/tags?${query.toString()}`);
  }
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm">
        {t("Ordenar por")}
        <select
          className="rounded-md border bg-background px-2 py-1"
          value={ordem}
          onChange={(e) => ir(1, tamanho, e.target.value === "desc" ? "desc" : "asc")}
        >
          <option value="asc">{t("Etiqueta")} ↑</option>
          <option value="desc">{t("Etiqueta")} ↓</option>
        </select>
      </label>
      <Paginacao
        pagina={pagina}
        tamanho={tamanho}
        total={total}
        totalDePaginas={Math.max(1, Math.ceil(total / tamanho))}
        onPagina={(p) => ir(p, tamanho, ordem)}
        onTamanho={(n) => ir(1, n, ordem)}
      />
    </div>
  );
}
