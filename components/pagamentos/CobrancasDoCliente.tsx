"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useModulosLigados } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { formatCents } from "@/lib/money";

import { COR_DA_SITUACAO, ROTULO_DA_SITUACAO, type CobrancaDaTela } from "./situacao";

/**
 * As últimas cobranças de um contato ou de um negócio. Contato sem negócio não tem
 * linha do tempo: o histórico dele é esta lista. Sem cobrança, não desenha nada.
 */
export function CobrancasDoCliente(alvo: { contactId: string } | { leadId: string }) {
  const t = useT();
  const ligado = useModulosLigados().includes("link_de_pagamento");
  const filtro = "leadId" in alvo ? `lead_id=${alvo.leadId}` : `contact_id=${alvo.contactId}`;
  const consulta = useQuery({
    queryKey: ["cobrancas", "do-cliente", filtro],
    enabled: ligado,
    staleTime: 30_000,
    retry: false,
    queryFn: async () => (await apiClient.get<{ data: CobrancaDaTela[] }>(`/api/v1/pagamentos/cobrancas?${filtro}&limit=10`)).data ?? [],
  });
  if (!ligado || consulta.isPending || (consulta.isSuccess && consulta.data.length === 0)) return null;
  return (
    <section data-testid="cobrancas-do-cliente">
      <h3 className="text-xs font-semibold text-text">{t("Cobranças")}</h3>
      {consulta.isError ? (
        <div className="mt-2 space-y-1">
          <p className="text-xs text-error-fg">{t("Não consegui ler as cobranças.")}</p>
          <Button size="sm" variant="outline" onClick={() => void consulta.refetch()}>{t("Tentar de novo")}</Button>
        </div>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {consulta.data.map((c) => (
            <li key={c.id}>
              <Link href={`/app/pagamentos?cobranca=${c.id}`} className="block space-y-1 rounded-md border border-border p-2 text-xs hover:bg-muted">
                <span className="flex flex-wrap items-center justify-between gap-1">
                  <strong className="tabular-nums">{formatCents(c.valor_cents, c.moeda)}</strong>
                  <span className="flex flex-wrap gap-1">
                    {c.teste && <Badge variant="warning">{t("Teste")}</Badge>}
                    <Badge variant={COR_DA_SITUACAO[c.status]}>{t(ROTULO_DA_SITUACAO[c.status])}</Badge>
                  </span>
                </span>
                {c.descricao && <span className="block wrap-anywhere text-text-muted">{c.descricao}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
