"use client";

import { Check } from "@phosphor-icons/react";
import { usePathname } from "next/navigation";
import { useT } from "@/hooks/i18n/useT";

import { cn } from "@/lib/utils";

export interface PassoVisivel {
  segmento: string;
  rotulo: string;
  cumprido: boolean;
}

/**
 * O indicador de progresso.
 *
 * Duas coisas mudaram, e as duas eram defeito:
 *
 * 1. A lista era FIXA aqui dentro. Ela mostrava "Loja" mesmo quando a
 *    integração estava desligada — o padrão de toda instalação pelo kit — e a
 *    pessoa via um passo que nunca lhe seria oferecido. Agora os passos chegam
 *    de `lib/onboarding/passos.ts`, a mesma fonte que decide a ordem e monta o
 *    resumo final.
 *
 * 2. "Concluído" era `índice < atual`: bastava estar num passo adiante para os
 *    anteriores ficarem verdes, inclusive os que a pessoa pulou e os que nunca
 *    apareceram. Agora quem responde é o estado gravado.
 *
 * O passo ATUAL continua saindo da rota — o header `x-pathname` que alimentava
 * isso antes nunca era escrito por ninguém, e o indicador ficava travado no
 * primeiro passo o wizard inteiro.
 *
 * Forma: UM só `<ol>`, que muda de desenho no corte `lg`.
 *
 * - A partir de `lg`, vertical, na coluna da esquerda: círculo à esquerda,
 *   rótulo à direita (pode quebrar sem desalinhar o círculo) e uma linha fina
 *   ligando um círculo ao próximo.
 * - Abaixo de `lg`, uma linha só de círculos (sem rótulo na tela) e, acima
 *   dela, "Etapa N de M · rótulo" com uma barra fina de progresso. O rótulo
 *   segue no DOM (`sr-only`), então a lista continua dizendo tudo a quem usa
 *   leitor de tela.
 *
 * A lista é única de propósito: duas listas (uma por tamanho de tela) fariam
 * o leitor de tela anunciar a navegação duas vezes.
 */
export function Stepper({ passos }: { passos: PassoVisivel[] }) {
  const t = useT();
  const pathname = usePathname() ?? "";
  const idx = passos.findIndex((p) => pathname.includes(`/${p.segmento}`));
  const total = passos.length;
  // Fora de um passo da lista (a tela final), o progresso está cheio.
  const posicao = idx >= 0 ? idx + 1 : total;
  const atual = idx >= 0 ? passos[idx] : null;

  return (
    <nav aria-label={t("Etapas da configuração")} className="w-full">
      {atual ? (
        <div className="mb-3 space-y-2 lg:hidden" data-testid="progresso-do-onboarding">
          <p className="text-sm text-text-muted">
            {t("Etapa {atual} de {total}")
              .replace("{atual}", String(posicao))
              .replace("{total}", String(total))}
            {" · "}
            <span className="font-bold text-text">{t(atual.rotulo)}</span>
          </p>
          <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-border">
            <div
              className="h-full rounded-full bg-accent"
              style={{ width: `${(posicao / total) * 100}%` }}
            />
          </div>
        </div>
      ) : null}
      <ol
        aria-label={t("Etapas da configuração")}
        className="flex w-full items-center justify-between gap-2 lg:flex-col lg:items-stretch lg:justify-start lg:gap-0"
      >
        {passos.map((p, i) => {
          const isActive = i === idx;
          const ultimo = i === total - 1;
          return (
            <li
              key={p.segmento}
              aria-current={isActive ? "step" : undefined}
              className={cn(
                "relative flex items-start lg:gap-3 lg:pb-7",
                ultimo && "lg:pb-0",
                // A linha que liga este círculo ao próximo, só na vertical.
                !ultimo &&
                  "lg:before:absolute lg:before:top-8 lg:before:bottom-1 lg:before:left-[13.5px] lg:before:w-px lg:before:bg-border",
              )}
            >
              <span
                className={cn(
                  "relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
                  isActive && "text-accent-foreground border-accent bg-accent",
                  !isActive && p.cumprido && "border-accent bg-accent-soft text-accent",
                  !isActive && !p.cumprido && "border-border-control bg-bg text-text-muted",
                )}
              >
                {!isActive && p.cumprido ? (
                  <Check size={14} weight="bold" aria-hidden />
                ) : (
                  <span aria-hidden>{i + 1}</span>
                )}
              </span>
              {/* Abaixo de `lg` o rótulo não cabe (sete frases em 390px), e a
                  frase "Etapa N de M · rótulo" acima já diz onde a pessoa está.
                  `sr-only` o mantém lido por leitor de tela. */}
              <span
                className={cn(
                  "sr-only lg:not-sr-only lg:pt-1 lg:text-sm lg:leading-5",
                  isActive ? "font-bold text-text" : "text-text-muted",
                )}
              >
                {t(p.rotulo)}
                {!isActive && p.cumprido ? (
                  <span className="sr-only"> ({t("Concluída")})</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
