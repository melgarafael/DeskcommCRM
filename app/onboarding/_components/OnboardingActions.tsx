import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * O rodapé de ações, o MESMO em todos os passos do onboarding.
 *
 * Cada passo punha os botões num lugar: "Continuar" só à direita num, "Pular" +
 * primário juntos à esquerda noutro, "Pular" à esquerda e primário à direita num
 * terceiro. Aqui há uma regra só:
 *
 * - `secondary` (Pular, Voltar): à esquerda, na largura do conteúdo do passo;
 * - `children` (a ação primária): à direita. Mais de uma ação primária (ex.:
 *   "Já conectei" e "Conectar") ficam juntas à direita, e a de destaque é a
 *   última no DOM;
 * - abaixo de `sm`, tudo empilha na ORDEM DO DOM, com a largura toda: secundária
 *   em cima, primária embaixo, perto do polegar. Não se inverte a ordem visual
 *   (nada de `flex-col-reverse`), para a ordem de Tab e de leitura coincidir
 *   com a que a pessoa vê (WCAG 2.4.3 e 1.3.2).
 */
export function OnboardingActions({
  secondary,
  children,
  className,
}: {
  secondary?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-testid="onboarding-acoes"
      className={cn(
        "flex flex-col gap-3 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      {secondary ? <div className="flex max-sm:[&>*]:w-full">{secondary}</div> : null}
      {children ? (
        <div className="flex gap-3 max-sm:flex-col sm:ml-auto sm:justify-end max-sm:[&>*]:w-full">
          {children}
        </div>
      ) : null}
    </div>
  );
}
