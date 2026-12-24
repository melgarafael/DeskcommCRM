"use client";

/**
 * A PORTA DO «MODO TV» — o link bem visível no cabeçalho do Desempenho.
 *
 * Antes (#6429, CR) a tela de TV era uma página `/app/tv` sem nenhum menu que
 * levasse até ela; a gerência só chegava decorando a URL. Agora o modo TV é um
 * modo da própria tela de Desempenho e este link é a porta: está no cabeçalho
 * de quem pode ler o Desempenho. A navegação é só leitura (`/app/metrics?modo=tv`).
 */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";

export function AbrirModoTv() {
  const t = useT();
  return (
    <Link
      href="/app/metrics?modo=tv"
      data-abrir-modo-tv
      className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
    >
      {t("Abrir modo TV")}
    </Link>
  );
}
