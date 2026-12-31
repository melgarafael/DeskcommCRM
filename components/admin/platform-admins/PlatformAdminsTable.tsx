"use client";

import { useMemo, useState } from "react";
import { Paginacao } from "@/components/ui/paginacao";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import { formatDistanceToNow } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { PlatformAdminEntry } from "@/hooks/useAdminPlatformAdmins";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeDate(iso: string, locale: Locale): string {
  try {
    return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: locale });
  } catch {
    return iso;
  }
}

function shortEmail(email: string | null): string {
  if (!email) return "—";
  const [local, domain] = email.split("@");
  if (!domain) return email;
  const shortDomain = domain.split(".")[0];
  return `${local}@${shortDomain}`;
}

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

export function PlatformAdminsTableSkeleton() {
  const t = useT();
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {[
              t("Usuário"),
              t("Concedido em"),
              t("Concedido por"),
              t("Escopo"),
              "MFA",
              t("Status"),
              t("Motivo"),
            ].map((h) => (
              <TableHead key={h}>{h}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: 4 }).map((_, i) => (
            <TableRow key={i}>
              {Array.from({ length: 7 }).map((__, j) => (
                <TableCell key={j}>
                  <Skeleton className="h-4 w-full" />
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

function EmptyState() {
  const t = useT();
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed py-16 text-center">
      <p className="text-sm font-medium text-muted-foreground">
        {t("Nenhum platform admin encontrado")}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {t("Os administradores da plataforma são definidos pelo responsável técnico da instalação.")}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reason cell with tooltip for long text
// ---------------------------------------------------------------------------

function ReasonCell({ reason }: { reason: string | null }) {
  if (!reason) return <span className="text-muted-foreground">—</span>;
  const MAX = 40;
  if (reason.length <= MAX) {
    return <span className="text-xs">{reason}</span>;
  }
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="cursor-help truncate text-xs underline decoration-dotted">
            {reason.slice(0, MAX)}…
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs break-words">{reason}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

interface PlatformAdminsTableProps {
  data: PlatformAdminEntry[];
}

export function PlatformAdminsTable({ data }: PlatformAdminsTableProps) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [ordem, setOrdem] = useState<"user" | "granted_at" | "status" | null>(null);
  const [direcao, setDirecao] = useState<"asc" | "desc">("asc");
  const linhas = useMemo(() => {
    if (!ordem) return data;
    return [...data].sort((a, b) => {
      const chave = (r: PlatformAdminEntry) =>
        ordem === "user"
          ? (r.user_email ?? r.user_id)
          : ordem === "status"
            ? r.revoked_at
              ? "revogado"
              : "ativo"
            : r.granted_at;
      const resultado = chave(a).localeCompare(chave(b), undefined, {
        sensitivity: "base",
        numeric: true,
      });
      return (direcao === "asc" ? resultado : -resultado) || a.user_id.localeCompare(b.user_id);
    });
  }, [data, ordem, direcao]);
  const totalDePaginas = Math.max(1, Math.ceil(linhas.length / tamanho));
  const paginaAtual = Math.min(pagina, totalDePaginas);
  const visiveis = linhas.slice((paginaAtual - 1) * tamanho, paginaAtual * tamanho);
  const ordenar = (campo: "user" | "granted_at" | "status") => {
    setDirecao(ordem === campo && direcao === "asc" ? "desc" : "asc");
    setOrdem(campo);
    setPagina(1);
  };
  if (data.length === 0) return <EmptyState />;

  return (
    <div className="space-y-3">
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead
                className="min-w-[200px]"
                aria-sort={
                  ordem === "user" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("user")}>
                  {t("Usuário")} {ordem === "user" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead
                className="w-[140px]"
                aria-sort={
                  ordem === "granted_at" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("granted_at")}>
                  {t("Concedido em")}{" "}
                  {ordem === "granted_at" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead className="w-[160px]">{t("Concedido por")}</TableHead>
              <TableHead className="w-[120px]">{t("Escopo")}</TableHead>
              <TableHead className="w-[60px]">MFA</TableHead>
              <TableHead
                className="w-[90px]"
                aria-sort={
                  ordem === "status" ? (direcao === "asc" ? "ascending" : "descending") : "none"
                }
              >
                <button type="button" onClick={() => ordenar("status")}>
                  {t("Status")} {ordem === "status" ? (direcao === "asc" ? "↑" : "↓") : "↕"}
                </button>
              </TableHead>
              <TableHead>{t("Motivo")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visiveis.map((row) => {
              const isRevoked = !!row.revoked_at;
              return (
                <TableRow key={row.id} className={isRevoked ? "opacity-60" : undefined}>
                  {/* User */}
                  <TableCell>
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-medium">
                        {row.user_email ?? (
                          <span className="font-mono text-xs text-muted-foreground">
                            {row.user_id.slice(0, 8)}
                          </span>
                        )}
                      </span>
                      {row.user_name && (
                        <span className="text-xs text-muted-foreground">{row.user_name}</span>
                      )}
                    </div>
                  </TableCell>

                  {/* Granted At */}
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {relativeDate(row.granted_at, localeDaData)}
                  </TableCell>

                  {/* Granted By */}
                  <TableCell className="text-xs text-muted-foreground">
                    {shortEmail(row.granted_by_email)}
                  </TableCell>

                  {/* Scope */}
                  <TableCell>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {row.scope ?? "platform"}
                    </Badge>
                  </TableCell>

                  {/* MFA Required */}
                  <TableCell>
                    {row.mfa_required ? (
                      <Badge variant="default" className="text-[10px]">
                        {t("Sim")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="text-[10px]">
                        {t("Não")}
                      </Badge>
                    )}
                  </TableCell>

                  {/* Status */}
                  <TableCell>
                    {isRevoked ? (
                      <Badge variant="destructive" className="text-[10px]">
                        {t("Revogado")}
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="border-green-500 text-[10px] text-green-700"
                      >
                        {t("Ativo")}
                      </Badge>
                    )}
                  </TableCell>

                  {/* Reason */}
                  <TableCell className="max-w-[200px]">
                    <ReasonCell reason={row.reason} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Paginacao
        pagina={paginaAtual}
        totalDePaginas={totalDePaginas}
        total={linhas.length}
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
