"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Toca a cena UMA vez, quando ela chega à tela.
 *
 * O HTML do servidor já traz a cena pronta. Só depois de montar, e só se a cena
 * ainda está fora da tela, ela recua para o começo (`espera`) e toca ao entrar
 * (`toca`). Sem JavaScript, com movimento reduzido ou com a cena já visível, nada
 * se esconde. As animações moram em `app/globals.css`, na seção `inicio-`.
 */
export function Palco({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const palco = ref.current;
    if (!palco || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    if (palco.getBoundingClientRect().top < window.innerHeight) return;

    palco.dataset.cena = "espera";
    const observador = new IntersectionObserver(
      ([entrada]) => {
        if (!entrada?.isIntersecting) return;
        palco.dataset.cena = "toca";
        observador.disconnect();
      },
      { threshold: 0.4 },
    );
    observador.observe(palco);
    return () => {
      observador.disconnect();
      delete palco.dataset.cena;
    };
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
