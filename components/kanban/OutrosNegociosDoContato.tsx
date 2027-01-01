"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { formatValorDoNegocio, MOEDA_PADRAO } from "@/lib/money";

export interface OutroNegocioResumo {
  id: string;
  title: string;
  status: string;
  value_cents: number | null;
  currency?: string | null;
  // Formato que `crm-summary` devolve: a rota tira os embeds e manda só os nomes.
  funil_nome?: string | null;
  etapa_nome?: string | null;
}

interface Props {
  contactId: string | null;
  leadAtualId: string;
  ativo: boolean;
  moedaPadrao?: string;
}

/**
 * Outros negócios do mesmo contato em todos os funis não arquivados (#6412, item 9).
 * Reaproveita `GET /api/v1/contacts/[id]/crm-summary` sem criar rota nova.
 * Usa `useEffect` + `AbortController` (mesmo padrão de `CRMSidePanel.tsx`) para
 * manter o dossiê independente de provedor extra e degrada em silêncio em erro.
 */
export function OutrosNegociosDoContato({
  contactId,
  leadAtualId,
  ativo,
  moedaPadrao = MOEDA_PADRAO,
}: Props): React.ReactElement | null {
  const t = useT();
  const chaveAtual = ativo && contactId ? `${contactId}:${leadAtualId}` : null;
  const [resultado, setResultado] = useState<{
    chave: string;
    itens: OutroNegocioResumo[];
  } | null>(null);

  useEffect(() => {
    if (!chaveAtual || !contactId) return;
    const controller = new AbortController();
    let cancelado = false;

    apiClient
      .get<{ data?: { leads?: OutroNegocioResumo[] } }>(
        `/api/v1/contacts/${contactId}/crm-summary`,
        { signal: controller.signal },
      )
      .then((res) => {
        if (cancelado) return;
        const lista = res?.data?.leads ?? [];
        setResultado({
          chave: chaveAtual,
          itens: lista.filter((l) => l.id !== leadAtualId),
        });
      })
      .catch(() => {
        if (!cancelado) setResultado({ chave: chaveAtual, itens: [] });
      });

    return () => {
      cancelado = true;
      controller.abort();
    };
  }, [chaveAtual, contactId, leadAtualId]);

  const itens = resultado && resultado.chave === chaveAtual ? resultado.itens : [];
  if (!chaveAtual || itens.length === 0) {
    return null;
  }

  function rotuloDoStatus(status: string): string {
    if (status === "open") return t("Aberto");
    if (status === "won") return t("Ganho");
    if (status === "lost") return t("Perdido");
    return status;
  }

  return (
    <section
      aria-label={t("Outros negócios deste contato")}
      className="border-t border-border pt-3"
    >
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-text-muted">
        {t("Outros negócios deste contato")} ({itens.length})
      </h3>
      <ul className="space-y-1.5">
        {itens.map((item) => {
          const contexto = [item.funil_nome, item.etapa_nome]
            .filter(Boolean)
            .join(" · ");
          const moeda = (item.currency ?? moedaPadrao).toUpperCase();
          return (
            <li key={item.id}>
              <Link
                href={`/app/leads/${item.id}`}
                className="flex flex-col gap-0.5 rounded-md border border-border px-2.5 py-2 text-xs transition-colors hover:bg-muted/60"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-text">
                    {item.title}
                  </span>
                  <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
                    {rotuloDoStatus(item.status)}
                  </span>
                </span>
                <span className="flex items-center justify-between gap-2 text-text-muted">
                  <span className="min-w-0 flex-1 truncate">{contexto}</span>
                  {item.value_cents != null && (
                    <span className="shrink-0 tabular-nums">
                      {formatValorDoNegocio(item.value_cents, moeda, { semCentavos: true })}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
