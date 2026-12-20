"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { Paginacao } from "@/components/ui/paginacao";

/**
 * Rodapé da aba Clientes de /admin/cobranca. A lista é lida no SERVIDOR, página
 * a página: navegar é trocar `?pagina=`/`?tamanho=` na URL (mantendo a aba), e
 * a página do servidor relê só aquele recorte.
 */
export function PaginacaoDosClientes({
  pagina,
  total,
  tamanho,
  className,
}: {
  pagina: number;
  total: number;
  tamanho: number;
  className?: string;
}) {
  const router = useRouter();
  const caminho = usePathname();
  const busca = useSearchParams();
  const totalDePaginas = Math.max(1, Math.ceil(total / tamanho));

  function ir(paginaNova: number, tamanhoNovo = tamanho) {
    const qs = new URLSearchParams(busca.toString());
    qs.set("aba", "clientes");
    qs.set("pagina", String(paginaNova));
    qs.set("tamanho", String(tamanhoNovo));
    router.push(`${caminho}?${qs.toString()}`);
  }

  return (
    <Paginacao
      className={className}
      pagina={Math.min(pagina, totalDePaginas)}
      totalDePaginas={totalDePaginas}
      total={total}
      tamanho={tamanho}
      onPagina={(n) => ir(n)}
      onTamanho={(n) => ir(1, n)}
    />
  );
}
