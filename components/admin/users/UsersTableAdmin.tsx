"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import Link from "next/link";
import { formatDistanceToNow } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Paginacao } from "@/components/ui/paginacao";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Users } from "@/lib/ui/icons";
import type { AdminUserRow, AdminUsersOrder } from "@/hooks/useAdminUsers";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Role badge
// ---------------------------------------------------------------------------

const ROLE_VARIANTS: Record<string, "success" | "info" | "warning" | "error" | "neutral"> = {
  admin: "error",
  manager: "warning",
  agent: "info",
  viewer: "neutral",
};

const ROLE_LABELS: Record<string, string> = {
  admin: "Admin",
  manager: "Manager",
  agent: "Agente",
  viewer: "Viewer",
};

function RoleBadge({ role }: { role: string }) {
  const t = useT();
  return <Badge variant={ROLE_VARIANTS[role] ?? "neutral"}>{t(ROLE_LABELS[role] ?? role)}</Badge>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeDate(iso: string | null, locale: Locale): string {
  if (!iso) return "—";
  try {
    return formatDistanceToNow(new Date(iso), {
      addSuffix: true,
      locale: locale,
    });
  } catch {
    return iso;
  }
}

// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------

export function UsersTableAdminSkeleton() {
  const t = useT();
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            {[t("E-mail"), t("Nome"), "Tenant", t("Papel"), t("Último acesso"), t("Status"), ""].map(
              (h) => (
                <TableHead key={h}>{h}</TableHead>
              ),
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {Array.from({ length: 5 }).map((_, i) => (
            <TableRow key={i}>
              {Array.from({ length: 7 }).map((__, j) => (
                <TableCell key={j}>
                  <Skeleton className="h-4 w-full max-w-[140px]" />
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
// Main component
// ---------------------------------------------------------------------------

interface UsersTableAdminProps {
  data: AdminUserRow[];
  pagina: number;
  tamanho: number;
  total: number;
  totalDePaginas: number;
  carregando: boolean;
  ordem?: AdminUsersOrder;
  direcao: "asc" | "desc";
  onOrdenar: (campo: AdminUsersOrder) => void;
  onPagina: (pagina: number) => void;
  onTamanho: (tamanho: number) => void;
}

export function UsersTableAdmin({
  data,
  pagina,
  tamanho,
  total,
  totalDePaginas,
  carregando,
  ordem,
  direcao,
  onOrdenar,
  onPagina,
  onTamanho,
}: UsersTableAdminProps) {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const cabecalho = (campo: AdminUsersOrder, label: string, className?: string) => (
    <TableHead
      className={className}
      aria-sort={ordem === campo ? (direcao === "asc" ? "ascending" : "descending") : "none"}
    >
      <button type="button" onClick={() => onOrdenar(campo)}>
        {label} {ordem === campo ? (direcao === "asc" ? "↑" : "↓") : "↕"}
      </button>
    </TableHead>
  );
  if (data.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-md border py-16 text-center text-muted-foreground">
        <Users size={36} weight="duotone" className="opacity-40" aria-hidden />
        <p className="text-sm font-medium">{t("Nenhum usuário encontrado")}</p>
        <p className="max-w-xs text-xs opacity-70">
          {t("Ajuste os filtros para refinar a busca.")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {cabecalho("email", t("E-mail"))}
              {cabecalho("full_name", t("Nome"), "w-[160px]")}
              {cabecalho("tenant_name", "Tenant", "w-[160px]")}
              {cabecalho("role", t("Papel"), "w-[100px]")}
              {cabecalho("last_sign_in_at", t("Último acesso"), "w-[160px]")}
              {cabecalho("status", t("Status"), "w-[100px]")}
              <TableHead className="w-[60px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((row) => (
              <TableRow key={`${row.user_id}:${row.organization_id}`}>
                <TableCell className="font-mono text-xs">{row.email ?? "—"}</TableCell>
                <TableCell className="font-medium">
                  {row.full_name ?? <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-xs font-medium">{row.tenant_name}</span>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {row.tenant_slug}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <RoleBadge role={row.role} />
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {relativeDate(row.last_sign_in_at, localeDaData)}
                </TableCell>
                <TableCell>
                  {row.revoked_at ? (
                    <Badge variant="error">{t("Revogado")}</Badge>
                  ) : (
                    <Badge variant="success">{t("Ativo")}</Badge>
                  )}
                </TableCell>
                <TableCell>
                  <Link
                    href={`/admin/users/${row.user_id}`}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    {t("Ver")}
                  </Link>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <Paginacao
        pagina={pagina}
        totalDePaginas={totalDePaginas}
        total={total}
        tamanho={tamanho}
        carregando={carregando}
        onPagina={onPagina}
        onTamanho={onTamanho}
      />
    </div>
  );
}
