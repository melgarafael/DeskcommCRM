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
 * - `children` (a ação primária): à direita;
 * - abaixo de `sm`, a primária vem em cima, com a largura toda, e a secundária
 *   embaixo — o polegar alcança primeiro o que importa.
 *
 * Mais de uma ação primária (ex.: "Já conectei" e "Conectar") ficam juntas à
 * direita; no celular, a de destaque (a última no DOM) fica em cima.
 *
 * Mais de uma ação primária (ex.: "Já conectei" e "Conectar") ficam juntas à
 * direita; no celular, a de destaque (a última no DOM) fica em cima.
 *
 * A ordem no DOM é secundária → primária (ordem de tab da esquerda para a
 * direita); no celular, `flex-col-reverse` só inverte o desenho.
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
        "flex flex-col-reverse gap-3 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      {secondary ? <div className="flex max-sm:[&>*]:w-full">{secondary}</div> : null}
      {children ? (
        <div className="flex gap-3 max-sm:flex-col-reverse sm:ml-auto sm:justify-end max-sm:[&>*]:w-full">
          {children}
        </div>
      ) : null}
    </div>
  );
}
