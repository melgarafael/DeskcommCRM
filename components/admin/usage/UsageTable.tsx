"use client";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paginacao } from "@/components/ui/paginacao";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ChartBar } from "@/lib/ui/icons";
import type { UsageTenantRow } from "@/app/api/v1/admin/usage/route";
import type { UsageRange } from "@/hooks/useAdminUsage";
import { formatCentsUSD } from "@/lib/money";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

// DÓLAR: o número é `llm_calls.cost_cents`, e `pricing.ts` cota o provedor em USD.
const fmtUSD = formatCentsUSD;

function fmtNum(n: number, tag: string): string {
  return n.toLocaleString(tag);
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

function exportCSV(tenants: UsageTenantRow[], range: UsageRange): void {
  const headers = [
    "organization_id",
    "tenant",
    "slug",
    "agente",
    "mensagens",
    "conversas",
    "invocacoes_ai",
    "tokens",
    "custo_usd",
    "chamadas_sem_preco",
  ];

  const rows = tenants.map((t) => [
    t.organization_id,
    `"${t.tenant_name.replace(/"/g, '""')}"`,
    t.tenant_slug,
    t.agent_name ? `"${t.agent_name.replace(/"/g, '""')}"` : "",
    t.messages_count,
    t.conversations_count,
    t.ai_invocations_count,
    t.ai_tokens_total,
    (t.ai_cost_cents / 100).toFixed(2),
    t.ai_unpriced_count ?? 0,
  ]);

  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `usage-${range}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface UsageTableProps {
  tenants: UsageTenantRow[];
  range: UsageRange;
}

export function UsageTable({ tenants, range }: UsageTableProps) {
  const t = useT();
  const tag = useTagDeIdioma();
  // A rota já devolve o uso de TODOS os tenants do período (o CSV exporta a
  // lista inteira): a página é um recorte na tela, e o total é o da lista.
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const totalDePaginas = Math.max(1, Math.ceil(tenants.length / tamanho));
  // Trocar o período pode encolher a lista: a página atual deixa de existir.
  const paginaValida = Math.min(pagina, totalDePaginas);
  const daPagina = tenants.slice((paginaValida - 1) * tamanho, paginaValida * tamanho);
  if (tenants.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-md border py-16 text-center text-muted-foreground">
        <ChartBar size={36} weight="duotone" className="opacity-40" aria-hidden />
        <p className="text-sm font-medium">{t("Nenhum tenant encontrado")}</p>
        <p className="max-w-xs text-xs opacity-70">
          {t("Não há dados de uso no período selecionado.")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-muted-foreground">{t("Uso por tenant")}</h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => exportCSV(tenants, range)}
          className="gap-1.5 text-xs"
        >
          {t("Exportar CSV")}
        </Button>
      </div>

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tenant</TableHead>
              <TableHead>{t("Agente")}</TableHead>
              <TableHead className="text-right">{t("Mensagens")}</TableHead>
              <TableHead className="text-right">{t("Conversas")}</TableHead>
              <TableHead className="text-right">{t("Invoc. AI")}</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="text-right">{t("Custo AI")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {daPagina.map((row) => (
              <TableRow key={row.organization_id}>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">{row.tenant_name}</span>
                    <Badge variant="secondary" className="w-fit px-1.5 py-0 text-[10px]">
                      {row.tenant_slug}
                    </Badge>
                  </div>
                </TableCell>
                <TableCell className="text-sm">
                  {row.agent_name ?? (
                    <span className="text-muted-foreground">{t("Nenhum agente publicado")}</span>
                  )}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.messages_count, tag)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.conversations_count, tag)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.ai_invocations_count, tag)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">
                  {fmtNum(row.ai_tokens_total, tag)}
                </TableCell>
                <TableCell className="text-right text-sm font-medium tabular-nums">
                  {fmtUSD(row.ai_cost_cents)}
                  {!!row.ai_unpriced_count && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {row.ai_unpriced_count} {t("chamadas sem preço")}
                    </span>
                  )}
                  {!!row.ai_reserva_da_assinatura_count && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {row.ai_reserva_da_assinatura_count} {t("chamadas na reserva da assinatura")}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Paginacao
        pagina={paginaValida}
        totalDePaginas={totalDePaginas}
        total={tenants.length}
        tamanho={tamanho}
        onPagina={setPagina}
        onTamanho={(n) => {
          setTamanho(n);
          setPagina(1);
        }}
      />
    </div>
  );
}
