"use client";

import Link from "next/link";

import { AvisoFechavel } from "@/components/ui/AvisoFechavel";
import { useT } from "@/hooks/i18n/useT";
import { fraseDaFaixa } from "@/lib/cobranca/faixa";

/**
 * A faixa de teste grátis em `/app` (spec da cobrança §9): só para o admin da
 * empresa, só com a cobrança ligada, nos últimos 7 dias. É porta, não trava:
 * leva ao painel do plano.
 */
export function FaixaDoTesteGratis({ dias }: { dias: number }) {
  const t = useT();
  return (
    <AvisoFechavel
      chave="teste-gratis"
      versao={`teste-gratis:${dias}`}
      role="status"
      className="border-b border-sky-300 bg-sky-50 px-4 py-2 text-sm text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-50"
      conteudoClassName="flex-wrap justify-center gap-2"
    >
      <span>{t(fraseDaFaixa(dias)).replace("{n}", String(dias))}</span>
      <Link href="/app/settings/billing" className="font-medium underline">
        {t("Ver o plano")}
      </Link>
    </AvisoFechavel>
  );
}
