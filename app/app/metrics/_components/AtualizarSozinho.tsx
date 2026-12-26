"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Na TV ninguém aperta atualizar: a página de servidor é refeita a cada 20 s. */
export function AtualizarSozinho({ intervaloMs = 20_000 }: { intervaloMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = window.setInterval(() => router.refresh(), intervaloMs);
    return () => window.clearInterval(id);
  }, [intervaloMs, router]);
  return null;
}
