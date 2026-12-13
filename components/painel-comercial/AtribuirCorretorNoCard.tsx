"use client";

/**
 * O botão "Atribuir corretor" no card do lead.
 *
 * Só aparece quando a organização ligou o painel comercial E o lead é de um
 * empreendimento coberto por uma fila da roleta (o servidor responde; papel
 * abaixo do mínimo = 403 e o botão não aparece). Leva à aba Roleta com o lead
 * escolhido — é lá que a roleta indica o próximo e a pessoa confirma.
 *
 * Sem capacidade, não faz pedido nenhum: as outras organizações não pagam nada.
 */
import Link from "next/link";
import { useEffect, useState } from "react";

import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";

export function AtribuirCorretorNoCard({ leadId }: { leadId: string }) {
  const t = useT();
  // `useActiveOrg` (e não `useCapacidadesLigadas`): é o que os testes do dossiê já simulam.
  const ligado = useActiveOrg()?.capacidades_ligadas?.includes("painel_comercial") ?? false;
  const [fila, setFila] = useState<{ fila: string; corretor_atual: string | null } | null>(null);

  useEffect(() => {
    if (!ligado) return;
    let vivo = true;
    fetch(`/api/v1/painel-comercial/roleta/lead/${leadId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { data?: { fila: { fila: string; corretor_atual: string | null } | null } } | null) => {
        if (vivo) setFila(json?.data?.fila ?? null);
      })
      .catch(() => {
        if (vivo) setFila(null);
      });
    return () => {
      vivo = false;
    };
  }, [ligado, leadId]);

  if (!ligado || !fila) return null;
  return (
    <Link
      href={`/app/analise/comercial?${new URLSearchParams({ aba: "roleta", lead: leadId })}`}
      className="inline-flex items-center rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted"
      title={fila.corretor_atual ? `${t("Corretor atual")}: ${fila.corretor_atual}` : undefined}
    >
      {t("Atribuir corretor")}
    </Link>
  );
}
