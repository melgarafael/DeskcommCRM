"use client";
import Link from "next/link";
import { Warning } from "@/lib/ui/icons";
import { AvisoFechavel } from "@/components/ui/AvisoFechavel";
import type { AdminLgpdRequest, AdminLgpdStatus } from "@/hooks/useAdminLGPDRequests";
import { useT } from "@/hooks/i18n/useT";
import { STATUS_ENCERRADOS_SET } from "@/lib/lgpd/status-encerrados";

interface LgpdRiskBannerProps {
  requests: AdminLgpdRequest[];
}

/** Derivado de `STATUS_ENCERRADOS` — não é uma segunda lista para divergir. */
export const TERMINAL_STATUSES: ReadonlySet<AdminLgpdStatus> = STATUS_ENCERRADOS_SET;

export function LgpdRiskBanner({ requests }: LgpdRiskBannerProps) {
  const t = useT();
  const active = requests.filter((r) => !TERMINAL_STATUSES.has(r.status));
  const critical = active.filter(
    (r) => r.risk_level === "expired" || r.risk_level === "at_risk",
  );

  if (critical.length === 0) return null;

  const count = critical.length;
  const expiradas = critical.filter((r) => r.risk_level === "expired").length;
  const vencendo = count - expiradas;

  return (
    <AvisoFechavel
      chave="lgpd-risco"
      versao={`expiradas:${expiradas}:vencendo:${vencendo}`}
      role="alert"
      className="sticky top-0 z-10 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
      conteudoClassName="justify-between gap-4"
    >
      <div className="flex items-center gap-3">
        <Warning
          size={18}
          weight="fill"
          className="shrink-0 text-red-600 dark:text-red-400"
          aria-hidden
        />
        <span>
          <strong>{count}</strong>{" "}
          {count === 1
            ? t("solicitação vencendo em menos de 24h ou já vencida")
            : t("solicitações vencendo em menos de 24h ou já vencidas")}
          {" — "}
          {t("ação imediata requerida.")}
        </span>
      </div>
      <Link
        href="/admin/lgpd?risk_level=expired"
        className="shrink-0 text-xs font-medium underline underline-offset-2 hover:opacity-80"
      >
        {t("Ver detalhes")}
      </Link>
    </AvisoFechavel>
  );
}
