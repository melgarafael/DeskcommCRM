"use client";

/**
 * As abas de "Execuções de IA".
 *
 * Eram duas listas escritas à mão, uma na tela de execuções e outra no
 * roteamento — e a terceira aba (o traço do turno, #3201) teria de ser
 * acrescentada nas duas, com o risco de uma delas esquecer. Aqui a lista é uma
 * só; quem some é o link da aba em que se está.
 */
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";

const ABAS = [
  { href: "/app/ai/runs", rotulo: "Execuções" },
  { href: "/app/ai/runs?tab=roteamento", rotulo: "Roteamento" },
  { href: "/app/ai/runs?tab=traco", rotulo: "Traço do turno" },
] as const;

export type AbaDasExecucoes = (typeof ABAS)[number]["rotulo"];

export function AbasDasExecucoes({ atual }: { atual: AbaDasExecucoes }) {
  const t = useT();
  return (
    <div className="mt-2 flex flex-wrap gap-3 text-sm">
      {ABAS.map((aba) =>
        aba.rotulo === atual ? (
          <span key={aba.href} aria-current="page" className="font-medium">
            {t(aba.rotulo)}
          </span>
        ) : (
          <Link key={aba.href} href={aba.href} className="underline">
            {t(aba.rotulo)}
          </Link>
        ),
      )}
    </div>
  );
}
